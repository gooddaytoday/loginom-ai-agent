"""Local, receipt-bound staged runs. Never execute scenario payloads.

Only this run's registered adjacent temporary files may be removed. Unknown or
changed files, including uncertain outcomes after interruption, are retained.
"""
import argparse
import copy
import hashlib
import json
import os
import re
from pathlib import Path
import stat
import sys
import tempfile
import uuid

import beautify
import public_api
import quality

DATA_FILE_MAX=16*1024*1024
DATA_FILES_TOTAL=64*1024*1024


def require(condition, message):
    if not condition: raise ValueError(message)


def identity(path):
    path = Path(path)
    require(not path.is_symlink() and path.is_file(), 'Owned path is missing/nonregular/symlink: ' + str(path))
    details = path.lstat()
    require(stat.S_ISREG(details.st_mode) and not getattr(details, 'st_file_attributes', 0) & 1024, 'Owned path is a reparse point/nonregular file')
    return {'device': details.st_dev, 'inode': details.st_ino, 'sha256': beautify.file_hash(path)}


def implementation_hash():
    root = Path(__file__).resolve().parent.parent
    def files(directory):
        pending = [directory]
        found = []
        try:
            while pending:
                with os.scandir(pending.pop()) as entries:
                    names = set()
                    for entry in entries:
                        name = Path(entry.name)
                        if name in names:
                            return sorted(path for path in directory.rglob('*') if path.is_file())
                        names.add(name)
                        details = entry.stat(follow_symlinks=False)
                        if entry.is_symlink() or getattr(details, 'st_file_attributes', 0) & 1024:
                            return sorted(path for path in directory.rglob('*') if path.is_file())
                        if entry.is_file(follow_symlinks=False):
                            found.append(Path(entry.path))
                        elif entry.is_dir(follow_symlinks=False):
                            pending.append(Path(entry.path))
            return sorted(found)
        except OSError:
            return sorted(path for path in directory.rglob('*') if path.is_file())
    payload = [(str(path.relative_to(root)), beautify.file_hash(path)) for folder in ('scripts', 'resources') for path in files(root / folder) if '__pycache__' not in path.parts]
    return hashlib.sha256(json.dumps(payload, separators=(',', ':')).encode()).hexdigest()


def dependencies(source, *, _context=None):
    import external_references

    _, data, roots = beautify.load(source)
    files = quality.dependency_files(source, _context, data=data)
    references = list(files)
    # FileName settings are not evaluated. Only literal local relative files
    # can supply a receipt; dynamic bindings remain explicit limitations.
    context=Path(_context).resolve() if _context is not None else Path(source).resolve().parent
    observed={};used=0
    for root in roots.values():
        for element in root.iter():
            for key, value in element.attrib.items():
                if key.lower() != 'filename' or not value: continue
                if external_references.package_hint(value,references,context):
                    files.append({'hint':value,'path':external_references.lexical_path(context,value),'purpose':'opaque_external_package','inspection':external_references.INSPECTION,'exists':None,'sha256':None,'verified':False,'bytes':0,'reason':'external package not inspected'})
                    continue
                path = Path(value.replace('\\', '/'))
                if path.is_absolute() or path.drive or ':' in value or value.startswith(('/','\\')):
                    files.append({'hint':value,'path':str(path),'purpose':'literal_data_file','exists':None,'sha256':None,'verified':False,'bytes':0,'reason':'absolute_drive_or_unc_data_hint_unverified'})
                    continue
                candidate=Path(os.path.abspath(context/path)) if not path.is_absolute() and ':' not in value else path
                key=str(candidate)
                if key not in observed:
                    observed[key]=data_dependency(candidate,context,DATA_FILES_TOTAL-used)
                    if observed[key]['verified']:used+=observed[key]['bytes']
                files.append({'hint':value,'path':key,'purpose':'literal_data_file',**observed[key]})
    return sorted(files, key=lambda row:(row['path'], row['hint']))


def data_dependency(path,context,budget):
    record={'exists':None,'sha256':None,'verified':False,'bytes':0,'reason':'outside_proved_context'}
    if not path.is_absolute() or not path.is_relative_to(context):return record
    # Do not follow file/ancestor symlinks or reparse points into another context.
    try:
        for candidate in (path,*[p for p in path.parents if p.is_relative_to(context)]):
            details=candidate.lstat()
            if stat.S_ISLNK(details.st_mode) or getattr(details,'st_file_attributes',0)&1024:
                return {**record,'reason':'symlink_or_reparse_context_unverified'}
        details=path.lstat()
        if not stat.S_ISREG(details.st_mode):return {**record,'reason':'nonregular_data_file'}
        if details.st_size>DATA_FILE_MAX or details.st_size>budget:
            return {**record,'exists':True,'reason':'data_hash_size_or_total_budget_exceeded'}
        digest=hashlib.sha256();read=0
        with path.open('rb') as stream:
            opened=os.fstat(stream.fileno())
            require((opened.st_dev,opened.st_ino)==(details.st_dev,details.st_ino),'Data file replaced while hashing')
            while True:
                chunk=stream.read(min(1024*1024,min(DATA_FILE_MAX,budget)-read+1))
                if not chunk:break
                read+=len(chunk)
                if read>min(DATA_FILE_MAX,budget):return {**record,'exists':True,'reason':'data_file_grew_beyond_hash_budget'}
                digest.update(chunk)
        require(path.lstat().st_size==read and path.lstat().st_ino==opened.st_ino,'Data file changed while hashing')
        return {**record,'exists':True,'verified':True,'sha256':digest.hexdigest(),'bytes':read,'reason':'bounded_literal_context_hash; runtime availability not proved'}
    except FileNotFoundError:return {**record,'exists':False,'reason':'data_file_missing'}
    except OSError:return {**record,'reason':'data_file_access_unverified'}


def unlinked_work_path(work, source_root=None):
    path = Path(os.path.abspath(work))
    for candidate in (*reversed(path.parents), path):
        try:
            details = candidate.lstat()
        except FileNotFoundError:
            continue
        linked = stat.S_ISLNK(details.st_mode) or getattr(details, 'st_file_attributes', 0) & 1024
        if linked:
            require(candidate != path and
                    (source_root is None or not candidate.parent.resolve().is_relative_to(source_root)),
                    'Evidence workdir cannot use a symlink or reparse point')
    return path.resolve()


def state_path(work):
    return Path(work).resolve() / 'run.json'


def save(work, state):
    root = Path(state['source_root']) if 'source_root' in state else None
    work = unlinked_work_path(work, root)
    if 'work_identity' in state:
        require(directory_identity(work) == state['work_identity'], 'Evidence directory replaced')
    path = state_path(work)
    require(not path.is_symlink(), 'State file cannot be a symlink')
    descriptor, name = tempfile.mkstemp(prefix='.run-', dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, 'w', encoding='utf8') as stream:
            stream.writelines(json.JSONEncoder(ensure_ascii=False, indent=2).iterencode(state))
        os.replace(temporary, path)
    finally:
        if temporary.exists(): temporary.unlink()


def load(work):
    return _capture_state(work)[0]


def _capture_state(work):
    path = state_path(work)
    require(not path.is_symlink(), 'State file cannot be a symlink')
    details = path.lstat()
    require(stat.S_ISREG(details.st_mode) and not getattr(details, 'st_file_attributes', 0) & 1024,
            'State file must be regular and cannot be a symlink or reparse point')
    captured = path.read_bytes()
    state = json.loads(captured.decode('utf8'), object_pairs_hook=beautify.unique_keys)
    require(state.get('version') == 1 and str(uuid.UUID(state['run_id'])) == state['run_id'], 'Unsupported run state')
    root = Path(state['source_root'])
    require(root.is_absolute() and root.resolve() == root and Path(state['source']).parent == root, 'Invalid registered source root')
    work = unlinked_work_path(work, root)
    require(Path(state['work']) == work and not root.is_relative_to(work), 'Invalid registered evidence workdir')
    if work.is_relative_to(root) or 'work_identity' in state:
        require(directory_identity(work) == state.get('work_identity'), 'Evidence directory replaced')
    return state, captured, path


def protected(state):
    return {state['source'], str(state_path(state['work']))} | {s['plan'] for s in state['stages']} | {state.get('package'), state.get('report')}


def evidence_target(state, name, additional=()):
    require(isinstance(name,str) and Path(name).name==name and '/' not in name and '\\' not in name, 'Invalid evidence basename')
    path=Path(state['work'])/name
    require(path.resolve()==path and str(path) not in protected(state)|set(additional), 'Evidence aliases source/plan/state/final/report or symlink')
    require(not path.exists() and not path.is_symlink(), 'Refuse to overwrite existing evidence artifact: '+str(path))
    return path


def reserve_evidence(state, names, additional=()):
    paths=[evidence_target(state,name,additional) for name in names]
    for name,path in zip(names,paths):
        with path.open('xb'):pass
        state.setdefault('evidence',{})[name]={'path':str(path),'identity':evidence_identity(path)}
        save(state['work'],state)
    return paths


def validate_evidence(state, name, expected_sha=None):
    record=state.get('evidence',{}).get(name)
    require(isinstance(record,dict),'Evidence ownership was not registered')
    path=Path(state['work'])/name
    require(record['path']==str(path) and path.resolve()==path and str(path) not in protected(state), 'Evidence aliases protected file or escapes registered workdir')
    require(evidence_identity(path)==record['identity'], 'Evidence identity/hash changed; retain artifact')
    if expected_sha is not None:require(record['identity']['sha256']==expected_sha,'Evidence hash differs from verified receipt')
    return path


def write_evidence(state, name, payload):
    path=validate_evidence(state,name);record=state['evidence'][name]
    with path.open('r+b') as stream:
        details=os.fstat(stream.fileno())
        require((details.st_dev,details.st_ino)==(record['identity']['device'],record['identity']['inode']),'Evidence replaced during write; retain artifact')
        stream.write(payload);stream.truncate()
    require(identity(path)['sha256']==hashlib.sha256(payload).hexdigest(),'Evidence changed during write')
    record['identity']=evidence_identity(path);save(state['work'],state)


def evidence_identity(path):
    result=identity(path);details=Path(path).lstat()
    return {**result,'ctime_ns':details.st_ctime_ns,'mtime_ns':details.st_mtime_ns}


def directory_identity(path):
    path=Path(path)
    require(path.resolve()==path and not path.is_symlink() and path.is_dir(),'Evidence directory missing/replaced/symlink')
    details=path.lstat()
    require(not getattr(details,'st_file_attributes',0)&1024,'Evidence directory is a reparse point')
    return {'device':details.st_dev,'inode':details.st_ino}


def validate_stage_evidence(state,row):
    validate_evidence(state,row['plan_snapshot'],row['plan_sha256'])
    require(row.get('identity') is not None,'Stage output identity is unknown')
    validate_evidence(state,row['snapshot'],row['identity']['sha256'])


def cleanup_paths(state):
    paths = []
    eligible = {'verified', 'cleanup_pending'}
    if 'contract' not in state and state['status'] in ('active', 'cleaning'):
        # Legacy apply could record both snapshots just before the verified checkpoint.
        eligible.add('snapshotting')
    for row in state['stages']:
        if row['status'] == 'cleaned':
            continue
        validate_stage_evidence(state, row)
        require(row['status'] in eligible, 'Incomplete stage outcome; retain unverified temporary file')
        paths.append((row, cleanup_path(state, row)))
    return paths


def stage_path(state, row):
    path = Path(row['output'])
    expected = '.package-beautify-' + state['run_id'] + '-' + str(row['number']) + '.lgp'
    require(path.is_absolute() and path.name == expected and path.parent == Path(state['source_root']) and path.resolve() == path and str(path) not in protected(state), 'Owned temporary path escapes registered run or aliases protected file')
    return path


def owned(state, row):
    path = stage_path(state, row)
    require(row.get('identity') is not None and identity(path) == row['identity'], 'Owned temporary identity/hash changed; retain file')
    return path


def cleanup_path(state, row):
    path = stage_path(state, row)
    if row['status'] == 'cleanup_pending' and not os.path.lexists(path):
        return None
    return owned(state, row)


def hide(path):
    if os.name != 'nt': return
    import ctypes
    attributes = ctypes.windll.kernel32.GetFileAttributesW(str(path))
    require(attributes != 0xFFFFFFFF and ctypes.windll.kernel32.SetFileAttributesW(str(path), attributes | 2), 'Cannot hide owned temporary file')


def child_work_directories(work, root, receipts):
    adjacent_name = work.relative_to(root).parts[0].rstrip(' .').casefold()
    require(not adjacent_name.endswith(('.lgp', '.changes.md')) and
            not adjacent_name.startswith('.package-beautify-'), 'Evidence workdir aliases an adjacent run artifact')
    directories = [work]
    for parent in work.parents:
        if os.path.lexists(parent):
            require(parent.is_dir(), 'Evidence workdir parent is not a directory')
            break
        directories.append(parent)
    for receipt in receipts:
        if not receipt['hint'] or '://' in receipt['path']:
            continue
        # References.xml paths are lexical Windows-style hints. Compare local
        # footprints without resolving or inspecting opaque library targets.
        path = Path(receipt['path'].replace('\\', '/'))
        if path.is_absolute():
            path = Path(os.path.abspath(path))
            require(not any(directory.is_relative_to(path) or path.is_relative_to(directory)
                            for directory in directories),
                    'Evidence workdir overlaps a dependency path')
    return list(reversed(directories))


def begin(source, work, *, contract=None):
    source = Path(source).resolve(); work = unlinked_work_path(work, source.parent)
    require(source.suffix.lower() == '.lgp', 'Source must be a local .lgp file')
    require(not source.parent.is_relative_to(work), 'Evidence workdir cannot contain the source root')
    require(not os.path.lexists(work), 'Evidence workdir already exists')
    fingerprint = identity(source); beautify.load(source)
    if contract is not None:validate_contract(source,contract)
    receipts = dependencies(source)
    child_work = work.is_relative_to(source.parent)
    directories = child_work_directories(work, source.parent, receipts) if child_work else [work]
    implementation_pin = implementation_hash()
    for directory in directories:
        if child_work:
            unlinked_work_path(directory.parent, source.parent)
        directory.mkdir(mode=0o700, parents=not child_work, exist_ok=False)
    state = {'version':1, 'run_id':str(uuid.uuid4()), 'source':str(source), 'source_root':str(source.parent), 'source_identity':fingerprint, 'work':str(work), 'work_identity':directory_identity(work), 'implementation':implementation_pin, 'dependencies':receipts, 'status':'active', 'stages':[]}
    save(work, state)
    if contract is not None:
        state['contract']=json.loads(json.dumps(contract));state['contract_sha256']=contract_digest(contract);state['attempts']=[]
        reserve_evidence(state,['contract.json'])
        write_evidence(state,'contract.json',json.dumps(contract,ensure_ascii=False,sort_keys=True).encode('utf8'))
        save(work,state)
    return {'work':str(work), 'run_id':state['run_id'], 'source':str(source), 'relative_context_preserved':True}


def pending_attempts(state):
    return [{key:row.get(key) for key in ('step_id','attempt','status','fingerprint')} for row in state.get('attempts',[]) if row.get('status') in ('preflighting','applying')]


def require_no_pending_attempt(state):
    require(not pending_attempts(state),'Unknown apply outcome; pending attempt blocks dependent mutation. Preserve state and establish process quiescence; no automatic retry.')


def check(work, publication=False):
    state, registered_bytes, registered_path = _capture_state(work)
    require(state['status'] != 'cleaning', 'Interrupted stopped-run cleanup; repeat cleanup before any other action')
    require('contract' in state or not ('contract_sha256' in state or 'attempts' in state or 'contract.json' in state.get('evidence',{}) or any('design_snapshot' in row for row in state['stages'])),'CONTRACT_MISSING: contracted run cannot downgrade to legacy')
    if 'contract' in state:
        require(contract_digest(state['contract'])==state['contract_sha256'],'CONTRACT_CHANGED')
        snapshot=validate_evidence(state,'contract.json')
        require(json.loads(snapshot.read_text(encoding='utf8'))==state['contract'],'CONTRACT_CHANGED')
        for row in state['stages']:
            if row.get('status') in ('verified', 'cleanup_pending', 'cleaned'):
                require(row.get('design_check',{}).get('correctness_valid') is True,'CONTRACT_STAGE_CORRECTNESS_UNVERIFIED')
                validate_evidence(state,row['design_snapshot'],row['design_sha256'])
    require(identity(state['source']) == state['source_identity'], 'Original source identity/hash changed')
    require(implementation_hash() == state['implementation'], 'Implementation hash changed; start a new run')
    require(dependencies(state['source']) == state['dependencies'], 'Dependency hashes/context changed')
    for name in state.get('evidence',{}):validate_evidence(state,name)
    for preparation in state.get('preparations',[]):
        if 'directory_identity' in preparation:
            path=Path(state['work'])/preparation['views']
            require(directory_identity(path)==preparation['directory_identity'],'Evidence directory replaced')
            if preparation['status']=='prepared':
                require(directory_identity(path/'views')==preparation['render_directory_identity'],'Rendered directory replaced')
                for name,fingerprint in preparation['rendered_files'].items():require(evidence_identity(path/'views'/name)==fingerprint,'Rendered evidence changed')
    for row in state['stages']:
        require(beautify.file_hash(row['plan']) == row['plan_sha256'], 'Plan hash changed; start a new run')
        validate_stage_evidence(state,row)
        if row['status'] == 'cleaned':
            require(not Path(row['output']).exists() and not Path(row['output']).is_symlink(), 'Cleaned temporary path has been replaced; retain foreign file')
        elif row['status'] == 'verified': owned(state, row)
        elif row['status'] == 'cleanup_pending' and state['status'] == 'finished':
            cleanup_path(state, row)
        else: raise ValueError('Incomplete stage outcome; inspect run.json and recover without deleting unknown files')
    if state['status'] == 'finished':
        check_delivered_pair(state)
    require(state['status'] in (('active','finished','cleaned','publishing') if publication else ('active','finished','cleaned')), 'Partial publication outcome; retain final/report and inspect run.json before recovery')
    import cli_reports
    require(not registered_path.is_symlink(), 'State file cannot be a symlink')
    require(registered_path.read_bytes()==registered_bytes,'Registered state changed during check')
    registered_ref={'path':str(registered_path),'sha256':hashlib.sha256(registered_bytes).hexdigest()}
    summaries=[]
    steps={s['id']:s for s in state.get('contract',{}).get('steps',[])}
    for index,row in enumerate(state['stages'][:8]):
        step=row.get('step_id','unknown');operation=steps.get(step,{}).get('operation','unknown')
        pointer='/stages/'+str(index)+('/result' if 'result' in row else '')
        summary=cli_reports.execution_summary(row['result']) if isinstance(row.get('result'),dict) else 'unknown'
        def rebase(value):
            if isinstance(value,dict):return {k:pointer+v if isinstance(v,str) and v.startswith('/') and (k=='report_pointer' or k.endswith('_ref')) else rebase(v) for k,v in value.items()}
            if isinstance(value,list):return [rebase(v) for v in value]
            return value
        value={'step':step,'operation':operation,'status':row.get('status','unknown'),'source':'registered stage result','result_availability':'present' if 'result' in row else 'unavailable','reference':{**registered_ref,'pointer':pointer},'summary':rebase(summary)}
        if len(cli_reports.encoded(value))>2048:value['summary']={'report_pointer':pointer}
        for key in ('step','operation'):
            if len(cli_reports.encoded(value[key]))>128:value[key]={'report_pointer':'/stages/'+str(index)}
        summaries.append(value)
    pending=pending_attempts(state)
    return {'verified_stage_summaries':{'count':len(state['stages']),'entries':summaries,'reference':{**registered_ref,'pointer':'/stages'}},'valid':True, 'status':state['status'], 'verified_stages':len(state['stages']), 'source_sha256':state['source_identity']['sha256'], 'relative_context_preserved':True,
        'pending_attempts':pending,'pending_attempt_count':len(pending),'has_pending_attempts':bool(pending),
        'continuation':'blocked_pending_attempt' if pending else 'ordinary_contract_rules',
        'next_action':'Preserve registered state and unknown files; establish old process quiescence before any dependent action.' if pending else 'Follow ordinary contract checks; integrity is not permission to retry or publish.'}


def implementation(operation):
    if operation == 'structure': return quality
    if operation == 'modules':
        import modules
        return modules
    if operation == 'archive':
        import archive
        return archive
    import editorial
    return editorial



def contract_digest(contract):
    return hashlib.sha256(json.dumps(contract,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode('utf8')).hexdigest()


def preflight_required_results(source, contract, *, require_nonempty=True):
    """Read only original endpoint facts; no run or future-plan authority."""
    import result_contracts
    require(isinstance(contract, dict), 'REQUIRED_RESULTS_CONTRACT_OBJECT_REQUIRED')
    source_hash = beautify.file_hash(source)
    require(contract.get('source_sha256') == source_hash, 'STALE_OR_UNKNOWN_CONTRACT')
    requirements = contract.get('required_results', [])
    if require_nonempty:
        require(isinstance(requirements, list) and requirements, 'REQUIRED_RESULTS_NONEMPTY_LIST_REQUIRED')
    roots = beautify.load(source)[2] if requirements else {}
    records = result_contracts.validate_requirements(roots, requirements)
    require(beautify.file_hash(source) == source_hash, 'SOURCE_CHANGED_DURING_REQUIRED_RESULTS_CHECK')
    return {'valid':True, 'check':'original_required_result_endpoints', 'source_sha256':source_hash,
            'required_results':records, 'run_created':False, 'future_visibility_verified':False,
            'project_plan_verified':False, 'native_execution_verified':False}


def validate_contract(source,contract):
    import decisions
    beautify.exact_keys(contract,['schema','source_sha256','selected_modules','original_goal','quality_goal','steps','required_results','required_adaptive_scopes','consumer_interface_goal','retained_inherited_preservation','retained_source_context','terminal_interface_policy'],['schema','source_sha256','selected_modules','original_goal','quality_goal','steps'])
    require(contract['schema']=='package-beautify-run-contract-1','STALE_OR_UNKNOWN_CONTRACT')
    if 'terminal_interface_policy' in contract:require(contract['terminal_interface_policy']==__import__('terminal_interfaces').POLICY,'TERMINAL_INTERFACE_POLICY_CHANGED')
    validate_step_intentions(contract['steps'])
    preflight_required_results(source, contract, require_nonempty=False)
    decisions.analyze(source,contract['selected_modules']);decisions.validate_goal(contract['quality_goal'])
    require(not ('retained_inherited_preservation' in contract and 'retained_source_context' in contract), 'RETAINED_CONTEXT_MODES_EXCLUSIVE')
    if 'retained_source_context' in contract:
        import retained_source_context
        retained_source_context.validate(source, contract)
    if 'retained_inherited_preservation' in contract:
        import retained_inherited
        retained_inherited.validate(source, contract)
    if 'consumer_interface_goal' in contract:
        import projection_contracts
        projection_contracts.validate(source, contract['consumer_interface_goal'], contract['quality_goal'])
    if 'required_adaptive_scopes' in contract:
        import layout_contracts
        layout_contracts.validate(beautify.load(source)[2],contract['required_adaptive_scopes'])
    require(isinstance(contract['original_goal'],str) and contract['original_goal'].strip(),'Original goal basis required')


def validate_step_intentions(steps):
    """Reject incompatible promises/IDs before expensive source proof or sealing.

    Ordered existing step IDs remain the contract; successor native proofs are
    obtained at stage time rather than required in a speculative plan.
    """
    require(isinstance(steps,list) and steps,'Explicit promised steps required')
    seen=set()
    for row in steps:
        beautify.exact_keys(row,['id','operation','goal','require_module_split','require_notes','require_renames','require_adaptive_layout'],['id','operation','goal'])
        require(isinstance(row['id'],str) and row['id'] and row['id'] not in seen and row['operation'] in ('structure','modules','archive','editorial'),'Unknown/duplicate contract step')
        require(isinstance(row['goal'],str) and row['goal'].strip(),'Step goal basis required')
        require('require_module_split' not in row or type(row['require_module_split']) is bool and row['operation']=='modules','Invalid module-split requirement')
        for field in ('require_notes','require_renames','require_adaptive_layout'):
            require(field not in row or type(row[field]) is bool and row['operation']=='editorial','Invalid editorial requirement')
        seen.add(row['id'])


def _guard_terminal_cosmetic_admission(state,raw,step_id,admission):
    """Potential future structural work is not proof, and cosmetics cannot repair it."""
    if 'retained_source_context' not in state['contract']:return
    cosmetic=raw['operation']=='editorial' or raw['operation']=='modules' and raw.get('moves')==[]
    if not cosmetic or state['contract']['quality_goal']['kind']!='structure' or admission['status']!='requires_repair':return
    steps=state['contract']['steps'];current=next(index for index,row in enumerate(steps) if row['id']==step_id)
    completed={row.get('step_id') for row in state['stages'] if row['status']=='verified'}
    import retained_source_context
    closed={row['step_id'] for row in retained_source_context._verified_blocked_steps(state)}
    future=[row['id'] for row in steps[current+1:] if row['operation'] in ('structure','modules','archive') and row['id'] not in completed|closed]
    require(bool(future),'STRUCTURAL_ADMISSION_REQUIRES_REPAIR: terminal cosmetic stage cannot resolve prospective source-product findings')


def stage(work,plan_path, *, design_path=None,step_id=None,correction_basis=None,**flags):
    check(work);state=load(work)
    require_no_pending_attempt(state)
    if 'contract' not in state:
        require(design_path is None and step_id is None and correction_basis is None,'Design-bound stages require begin --contract')
        return _stage(work,plan_path,**flags)
    import decisions
    require(state['status']=='active','Run is not active')
    require(design_path is not None and isinstance(step_id,str),'Contracted stage requires --design and --step')
    step=next((row for row in state['contract']['steps'] if row['id']==step_id),None)
    require(step is not None,'Unknown immutable step ID')
    raw=json.loads(Path(plan_path).read_text(encoding='utf-8-sig'),object_pairs_hook=beautify.unique_keys)
    design=json.loads(Path(design_path).read_text(encoding='utf-8-sig'),object_pairs_hook=beautify.unique_keys)
    require(isinstance(raw,dict) and isinstance(design,dict),'STAGE_PLAN_AND_DESIGN_OBJECTS_REQUIRED')
    require(raw.get('operation')==step['operation'],'STEP_OPERATION_MISMATCH')
    import planning_feasibility
    early_source=state['stages'][-1]['output'] if state['stages'] else state['source']
    _,early_data,early_roots=beautify.load(early_source)
    early=planning_feasibility.inspect(early_roots,early_data,source_sha256=beautify.file_hash(early_source),
        implementation_sha256=state['implementation'],plan=raw,quality_goal=state['contract'].get('quality_goal'),
        contract=state['contract'],proof=design,
        _baseline_source_sha256=state['source_identity']['sha256'],_step_id=step_id)
    planning_feasibility.require_possible(early)
    fingerprint=contract_digest({'plan':{key:value for key,value in raw.items() if key!='source_sha256'},'flags':flags})
    validation_fingerprint=contract_digest({'plan':raw,'design':design,'flags':flags})
    prior=[row for row in state['attempts'] if row['step_id']==step_id]
    repeated=next((row for row in prior if row['status']=='verified' and row['fingerprint']==fingerprint or row['status']!='verified' and row.get('validation_fingerprint')==validation_fingerprint),None)
    if repeated is not None:
        if repeated['status']=='verified':
            require(repeated['stage_number']==len(state['stages']),'STEP_ALREADY_SUPERSEDED: only immediate current-head replay is reusable')
            existing=state['stages'][repeated['stage_number']-1]
            return {**existing['result'],'design_check':existing['design_check'],'output':existing['output'],'reused':True,'attempt':repeated['attempt']}
        require(repeated['status']=='preflight_failed','Unknown apply outcome; no automatic retry')
        return {**repeated['result'],'reused':True,'attempt':repeated['attempt']}
    require(len(prior)<3,'CORRECTION_LIMIT: initial attempt plus two changed corrections')
    require(not prior or isinstance(correction_basis,str) and correction_basis.strip(),'Changed correction requires diagnosed correction basis')
    attempt={'step_id':step_id,'attempt':len(prior)+1,'fingerprint':fingerprint,'validation_fingerprint':validation_fingerprint,'status':'preflighting','correction_basis':correction_basis}
    state['attempts'].append(attempt);save(work,state)
    source=state['stages'][-1]['output'] if state['stages'] else state['source']
    # Only this contracted call shares SOURCE analysis/prediction, never ACTUAL evidence.
    decision_context={'bound_design_sha256':decisions.digest(design)}
    input_files=[(Path(path),str(Path(path).resolve()),beautify.file_hash(path)) for path in (plan_path,design_path)]
    source_dependencies=dependencies(source)
    import projection_contracts
    history_context=projection_contracts._HistoricalContext(state,(plan_path,design_path))
    def fresh_inputs():
        for path,canonical,sha256 in input_files:
            require(str(path.resolve())==canonical and beautify.file_hash(path)==sha256,'STALE_STAGE_INPUT: plan/design changed during stage')
        require(implementation_hash()==state['implementation'],'Implementation hash changed during stage')
        require(dependencies(source)==source_dependencies,'STALE_STAGE_INPUT: dependencies changed during stage')
        require(decisions.digest(design)==decision_context['bound_design_sha256'],'STALE_DESIGN')
        decisions._fresh_call(source,decision_context)
    retained_token=None;preflight_result=None
    try:
        require(raw.get('operation')==step['operation'],'STEP_OPERATION_MISMATCH')
        projection_contracts.guard_source_inputs(state, raw, _history_context=history_context)
        if raw.get('carrier_projections'):
            goal = state['contract'].get('consumer_interface_goal')
            if goal is not None and goal.get('mode') == 'exact_consumer_fallback':
                projection_contracts.exact_projection_input(state, raw, _history_context=history_context)
            else:
                require(goal is not None and not state['stages'] and raw['source_sha256'] == goal['source_sha256'], 'CARRIER_IMMUTABLE_CONSUMER_GOAL_REQUIRED_BEFORE_WRITES')
            require([{key: row[key] for key in ('module', 'id', 'fallback_basis')} for row in raw['carrier_projections']] == goal['sources'], 'CARRIER_GOAL_SOURCE_OR_FALLBACK_SUBSTITUTION')
        if state['contract'].get('terminal_interface_policy') and raw['operation']=='structure':
            require(raw.get('terminal_interface_policy')==state['contract']['terminal_interface_policy'],'TERMINAL_INTERFACE_POLICY_REQUIRED')
        require(design.get('selection_state')=='selected' and design.get('technical_plans')==[raw],'DESIGN_PLAN_MISMATCH: bind the exact public plan with explicit choices')
        allowed=set(state['contract']['selected_modules'])|{module for row in state['stages'] for module in row['result'].get('module_map',{}).values()}
        require(set(design['selected_modules'])<=allowed,'OUT_OF_SCOPE_CONTRACT')
        require(not step.get('require_module_split') or bool(raw.get('moves')),'PROMISED_MODULE_SPLIT_MISSING')
        require(not step.get('require_notes') or any(selection.get('notes') for selection in raw.get('modules',[])),'PROMISED_NOTES_MISSING')
        require(not step.get('require_renames') or any(selection.get('renames') for selection in raw.get('modules',[])),'PROMISED_RENAMES_MISSING')
        require(not step.get('require_adaptive_layout') or raw.get('layout') and any(selection.get('layouts') for selection in raw.get('modules',[])), 'PROMISED_ADAPTIVE_LAYOUT_MISSING')
        if 'retained_source_context' in state['contract']:
            import retained_source_context
            retained_token=retained_source_context.guard(state, design, source,step_id=step_id)
        decision_context['admission_managed']={'state':state,'step_id':step_id,'token':retained_token}
        decision_context['admission_goal']=state['contract']['quality_goal']
        preflight_result=decisions._preflight(source,design,decision_context)
        _guard_terminal_cosmetic_admission(state,raw,step_id,preflight_result['structural_admission'])
        if raw['operation']=='archive':require(flags.get('allow_archive_relocation'), 'Archive requires --allow-archive-relocation')
        if raw['operation']=='structure':require(not raw.get('dependency_access_adjustments') or flags.get('allow_dependency_access_change'), 'Dependency access adjustment requires --allow-dependency-access-change')
        if raw['operation']=='modules':require(not raw.get('moves') or flags.get('allow_module_split'), 'Module split requires --allow-module-split')
        if raw['operation']=='editorial' and not flags.get('allow_destructive_note_rework'):
            require(not implementation('editorial').validate(source,public_api.plan(raw))['requires_destructive_note_rework'], 'Note replacement requires --allow-destructive-note-rework')
        fresh_inputs()
    except ValueError as error:
        attempt['status']='preflight_failed';attempt['result']={'valid':False,'diagnostic':str(error),'step':step_id,'attempt':attempt['attempt'],'corrections_remaining':3-attempt['attempt']}
        if preflight_result is not None:attempt['result']['structural_admission']=preflight_result['structural_admission']
        save(work,state);return {**attempt['result'],'reused':False}
    design_name='stage-'+str(len(state['stages'])+1)+'-design.json'
    evidence_target(state,design_name,[str(Path(plan_path).resolve()),str(Path(design_path).resolve())])
    attempt['status']='applying';save(work,state)
    # Unknown apply exceptions remain registered, and existing check() blocks
    # retry/publication without adopting or deleting any uncertain artifact.
    fresh_inputs()
    result=_stage(work,plan_path,contract_step=step_id,_history_context=history_context,**flags)
    history_context=None
    fresh_inputs()
    state=load(work);row=state['stages'][-1]
    private_inverse=[]
    audit=decisions._check_design(source,result['output'],design,decision_context,
        _scope_inverse_sink=private_inverse if retained_token is not None else None)
    fresh_inputs()
    require(audit['correctness_valid'],'CONTRACT_STAGE_CORRECTNESS_FAILED')
    if retained_token is not None:
        require(audit.get('topology_comparison',{}).get('valid') is True,'CONTRACT_STAGE_TOPOLOGY_FAILED')
        report=next(item['report'] for item in audit['correctness_checks'] if item['operator']==raw['operation'] and item['valid'])
        retained_source_context.verify_transition(retained_token,source,result['output'],raw,step_id,report,
            private_inverse[0] if len(private_inverse)==1 else None)
    name='stage-'+str(row['number'])+'-design.json'
    reserve_evidence(state,[name],[str(Path(design_path).resolve())]);write_evidence(state,name,json.dumps(design,ensure_ascii=False,sort_keys=True).encode('utf8'))
    row.update(design_snapshot=name,design_sha256=state['evidence'][name]['identity']['sha256'],design_check=audit,step_id=step_id,status='verified')
    if raw.get('terminal_interface_policy'):
        __import__('terminal_interfaces').actual(public_api.plan(raw),beautify.load(source)[2],beautify.load(result['output'])[2])
    fresh_inputs()
    state['attempts'][-1].update(status='verified',stage_number=row['number']);save(work,state)
    return {**result,'design_check':audit,'attempt':len(prior)+1}


def check_contract(state,output):
    import decisions
    import retained_inherited
    retained_inherited.initial_contract(state)
    steps={row.get('step_id') for row in state['stages']}
    missing=[row['id'] for row in state['contract']['steps'] if row['id'] not in steps]
    touched=set(state['contract']['selected_modules'])
    for row in state['stages']:touched.update(row['result'].get('changed_modules',[]));touched.update(row['result'].get('module_map',{}).values())
    _,data,modules=beautify.load(output);selected=sorted(touched&modules.keys())
    import interface_api
    api_bundle=interface_api.fresh(output,modules,data=data)
    quality=decisions._check_retained_design(output,selected,state['contract']['quality_goal'],api_bundle=api_bundle)
    metrics,provenance=original_metrics(state,output,modules,_api_bundle=api_bundle)
    quality['package_metrics']=metrics
    import package_metrics
    quality['module_plan_table']=package_metrics.module_table(metrics)
    quality['metric_provenance']=provenance
    # Final opacity is tied to the immutable run source, never output-self.
    quality['violations']=[row for row in quality['violations'] if row.get('metric')!='max_ports']
    quality['accepted_limitations']=[row for row in quality['accepted_limitations'] if row.get('metric')!='max_ports']
    port_findings,port_exceptions=decisions.port_limit_evaluation(metrics,state['contract']['quality_goal'],selected)
    quality['violations'].extend(port_findings);quality['accepted_limitations'].extend(port_exceptions)
    quality['design_valid']=not quality['violations']
    quality['original_goal_achieved']=quality['correctness_valid'] and quality['design_valid'] and not quality['accepted_limitations']
    if __import__('terminal_interfaces').requested(state):__import__('terminal_interfaces').final(state,modules)
    import result_contracts
    required_results = result_contracts.check_requirements(state, modules)
    import layout_contracts
    required_layouts = layout_contracts.check(state,modules,data,final_requirements(state,with_profiles=True,with_note_order=True,with_layout_profiles=True)) if layout_contracts.requested(state) else []
    import projection_contracts
    forwarding_lineage = projection_contracts.check(state, modules, _forwarding_lineage=True)
    consumer_interfaces = forwarding_lineage['interfaces']
    reference_forwardings = forwarding_lineage['forwardings']
    if reference_forwardings:
        proven_forwardings = {tuple(row['location']) for row in reference_forwardings}
        package_metrics.classify_reference_forwardings(metrics, proven_forwardings)
    input_infrastructure=projection_contracts.input_infrastructure(state,modules)
    scope_inputs=[row for row in input_infrastructure if row['kind']=='scope']
    direct_inputs=[row for row in input_infrastructure if row['kind']=='direct']
    if input_infrastructure:
        proven_inputs={tuple(key) for row in input_infrastructure for key in row['carriers']}
        for field in ('violations','accepted_limitations'):
            quality[field]=[row for row in quality[field] if not (row.get('metric')=='empty_group'
                and (row.get('module'),row.get('scope')) in proven_inputs)]
        package_metrics.classify_scope_input_carriers(metrics,{tuple(key) for row in scope_inputs for key in row['carriers']})
        package_metrics.classify_scope_input_carriers(metrics,{tuple(key) for row in direct_inputs for key in row['carriers']},kind='direct')
        quality['module_plan_table']=package_metrics.module_table(metrics)
        quality['design_valid']=not quality['violations']
        quality['original_goal_achieved']=quality['correctness_valid'] and quality['design_valid'] and not quality['accepted_limitations']
    if consumer_interfaces:
        # Only the source-bound actual carriers proved above are infrastructure.
        # Generic empty models retain the existing quality guard.
        proven = {tuple(key) for row in consumer_interfaces for key in row['carriers']}
        quality['violations'] = [row for row in quality['violations'] if not (
            row.get('metric') == 'empty_group' and (row.get('module'), row.get('scope')) in proven)]
        covered = {tuple(key) for row in consumer_interfaces for key in row['covered_physical_nodes']}
        covered_views = set()
        candidates = package_metrics.interface_rows(metrics)
        for screen in metrics['screens']:
            current = [row for row in candidates if row['module']==screen['module'] and row['id'].rpartition('/')[0]==screen['scope']]
            wide = {(row['module'],row['id']) for row in current if max(row['input'],row['output']) > state['contract']['consumer_interface_goal']['max_ports']}
            if wide and wide <= covered and all(row['effective_ports_verified'] for row in current):
                covered_views.add((screen['module'],screen['scope']))
        alternatives = []
        for field in ('violations', 'accepted_limitations'):
            remaining = []
            for finding in quality[field]:
                if finding.get('metric') == 'max_ports' and finding.get('reason')!='PORT_LIMIT_UNVERIFIED' and (
                        (finding.get('module'),finding.get('interface_id')) in covered if finding.get('interface_id') else
                        (finding.get('module'), finding.get('scope')) in covered_views):
                    alternatives.append({**finding, 'criterion_satisfied': True, 'physical_split': False,
                                         'basis': 'verified source API alternative; exact registered outputs and protected inputs preserved; actual narrow carrier routes proved'
                                         if state['contract']['consumer_interface_goal'].get('source_structure_policy') == 'verified'
                                         else 'immutable consumer-interface alternative; exact original source subtree preserved'})
                else: remaining.append(finding)
            quality[field] = remaining
        quality['consumer_port_alternatives'] = alternatives
        package_metrics.classify_consumer_carriers(metrics, proven)
        quality['module_plan_table'] = package_metrics.module_table(metrics)
        quality['design_valid'] = not quality['violations']
        quality['original_goal_achieved'] = quality['correctness_valid'] and quality['design_valid'] and not quality['accepted_limitations']
    result = {'original_goal_achieved':not missing and quality['original_goal_achieved'] and all(row['valid'] for row in required_results+required_layouts),
            'reference_output_forwardings': reference_forwardings,
            'scope_input_infrastructure':scope_inputs, 'direct_input_infrastructure':direct_inputs, 'consumer_interfaces': consumer_interfaces, 'consumer_interface_goal_satisfied': bool(consumer_interfaces) and all(row['consumer_interface_goal_satisfied'] for row in consumer_interfaces),
            'required_results': required_results, 'required_layouts':required_layouts, 'missing_steps':missing,'quality':quality,'affected_modules':selected}
    if state['contract'].get('consumer_interface_goal', {}).get('mode') == 'exact_consumer_fallback':
        result['original_goal_achieved'] = False
        quality['original_goal_achieved'] = False
        for alternative in quality.get('consumer_port_alternatives', []):
            alternative['criterion_satisfied'] = False
            alternative['consumer_interface_satisfied'] = True
            alternative['basis'] = 'Exact consumer fallback only; original wide physical interface retained'
        result['preferred_physical_goal_debt'] = 'Wide original physical outputs retained; physical replacement and native proof pending'
    preservation = retained_inherited.check(state, output) if 'retained_inherited_preservation' in state['contract'] else None
    if preservation is not None:
        result['retained_inherited_preservation'] = retained_inherited.assess(preservation, result, state['contract'])
        result['original_goal_achieved'] = False
        quality['design_valid'] = False
        quality['original_goal_achieved'] = False
    if 'retained_source_context' in state['contract']:
        import retained_source_context
        proof = retained_source_context.check(state, output)
        result['retained_source_context'] = retained_source_context.assess(proof, result, state['contract'])
        result['original_goal_achieved'] = quality['design_valid'] = quality['original_goal_achieved'] = False
    return result


def _verified_location_projection(state, output, cases, *, start_stage=0):
    import decisions
    require(type(start_stage) is int and 0<=start_stage<=len(state['stages']),'METRIC_PROVENANCE_START_STAGE_INVALID')
    locations={key:{'module':row['module'],'id':row['id']} for key,row in cases.items()}
    source_sha=beautify.file_hash(state['source']);expected_source=source_sha;stages=[]
    require(source_sha==state['source_identity']['sha256'],'METRIC_PROVENANCE_ORIGINAL_SOURCE_CHANGED')
    for stage_index,stage in enumerate(state['stages']):
        validate_stage_evidence(state,stage)
        path=validate_evidence(state,stage['design_snapshot'],stage['design_sha256'])
        design=json.loads(path.read_text(encoding='utf8'))
        require(design['source_sha256']==expected_source,'METRIC_PROVENANCE_STAGE_SOURCE_MISMATCH')
        ledger={row['case_id']:row for row in design['ledger']}
        for key,location in (locations.items() if stage_index>=start_stage else []):
            if location is None:continue
            current=decisions.case_id('package',location['module'],location['id'],cases[key]['kind'])
            require(current in ledger,'METRIC_PROVENANCE_SOURCE_CASE_MISSING')
            locations[key]=ledger[current]['expected_location']
        expected_source=stage['identity']['sha256'];stages.append(stage['design_sha256'])
    require(beautify.file_hash(output)==expected_source,'METRIC_PROVENANCE_FINAL_SOURCE_MISMATCH')
    return locations,{'source_sha256':source_sha,'stage_design_sha256':stages,'basis':'original source identities composed through verified stage ledgers','seed_source_sha256':state['stages'][start_stage-1]['identity']['sha256'] if start_stage else source_sha,'start_stage':start_stage,'head_sha256':expected_source}


def original_metrics(state, output, roots, *, _api_bundle=None):
    """Compose original identities through verified ledgers, never rebase them.

    The final-goal self-check is separate. An object introduced by any stage
    stays infrastructure relative to the run source even when later retained.
    """
    import agent_graph
    import decisions
    import package_metrics
    _,data,original=beautify.load(state['source'])
    graph=agent_graph.package_hierarchy(data,original,state['contract']['selected_modules'])
    cases={row['case_id']:row for row in graph['nodes']}
    locations,provenance=_verified_location_projection(state,output,cases)
    import interface_api
    _,actual_data,_=beautify.load(output)
    api_bundle=interface_api.fresh(output,roots,data=actual_data,reuse=_api_bundle)
    metrics=package_metrics.inventory(roots,source_graph=graph,locations=locations,source_roots=original,source_data=data,actual_data=actual_data,quality_goal=state['contract']['quality_goal'],api_evidence=api_bundle)
    return metrics,{key:provenance[key] for key in ('source_sha256','stage_design_sha256','basis')}


def _stage(work, plan_path, *, contract_step=None, _history_context=None, **flags):
    check(work); state = load(work); require(state['status'] == 'active', 'Run is not active')
    plan_path = Path(plan_path).resolve(); require(plan_path.is_file() and not plan_path.is_symlink(), 'Plan must be a regular local JSON file')
    digest = beautify.file_hash(plan_path)
    require(all(isinstance(v, bool) for v in flags.values()) and not flags.keys() - {'allow_module_split','allow_archive_relocation','allow_destructive_note_rework','allow_dependency_access_change'}, 'Unknown/nonboolean apply flag')
    if state['stages'] and (contract_step is None or state['stages'][-1].get('step_id')==contract_step) and state['stages'][-1]['plan'] == str(plan_path) and state['stages'][-1]['plan_sha256'] == digest:
        row = state['stages'][-1]; require(flags == row['flags'], 'Apply flags changed; start a new run')
        return {**row['result'], 'output':row['output'], 'reused':True}
    source = state['stages'][-1]['output'] if state['stages'] else state['source']
    raw=json.loads(plan_path.read_text(encoding='utf-8-sig'),object_pairs_hook=beautify.unique_keys)
    require(not raw.get('carrier_projections') or 'consumer_interface_goal' in state.get('contract', {}), 'CARRIER_IMMUTABLE_CONSUMER_GOAL_REQUIRED_BEFORE_WRITES')
    import projection_contracts
    projection_contracts.guard_source_inputs(state, raw, _history_context=_history_context)
    plan=public_api.plan(raw)
    operation=raw['operation']
    require(plan['source_sha256'] == beautify.file_hash(source), 'Stage plan must bind to actual previous verified output')
    selected = {'structure':'allow_dependency_access_change','modules':'allow_module_split','archive':'allow_archive_relocation','editorial':'allow_destructive_note_rework'}[operation]
    require(not flags.keys() - {selected}, 'Apply flag does not match operation')
    if operation=='archive':require(flags.get('allow_archive_relocation'), 'Archive requires --allow-archive-relocation')
    if operation=='modules':require(not plan['moves'] or flags.get('allow_module_split'), 'Module split requires --allow-module-split')
    validation=implementation(operation).validate(source,plan)
    if operation=='structure':require(not plan.get('dependency_access_adjustments') or flags.get('allow_dependency_access_change'), 'Dependency access adjustment requires --allow-dependency-access-change')
    if operation=='editorial':require(not validation.get('requires_destructive_note_rework') or flags.get('allow_destructive_note_rework'), 'Note replacement requires --allow-destructive-note-rework')
    if _history_context is not None:_history_context.fresh(state)
    _history_context=None  # Historical facts cannot supply current apply/audit authority.
    managed_flags = {'_managed_state': copy.deepcopy(state)} if raw.get('reference_output_forwardings') else {}
    number = len(state['stages']) + 1; output = Path(state['source_root']) / ('.package-beautify-' + state['run_id'] + '-' + str(number) + '.lgp')
    evidence_names=['stage-'+str(number)+'-plan.json','stage-'+str(number)+'.lgp']
    for name in evidence_names:evidence_target(state,name,[str(plan_path)])
    require(not output.exists() and not output.is_symlink() and str(output) not in protected(state)|{str(plan_path)},'Stage path already exists or aliases protected file')
    reserve_evidence(state,evidence_names,[str(plan_path)])
    # Reserve exclusively and record its identity BEFORE using any adjacent path.
    descriptor = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600); os.close(descriptor)
    row = {'number':number, 'source':source, 'source_sha256':beautify.file_hash(source), 'output':str(output), 'plan':str(plan_path), 'plan_sha256':digest, 'plan_snapshot':'stage-' + str(number) + '-plan.json', 'snapshot':'stage-' + str(number) + '.lgp', 'flags':flags, 'status':'reserved', 'identity':identity(output)}
    state['stages'].append(row); save(work, state)
    write_evidence(state,row['plan_snapshot'],plan_path.read_bytes())
    owned(state,row).unlink(); row['status'] = 'applying'; row['identity'] = None; save(work,state)
    result = implementation(operation).apply(source, plan, output, **flags, **managed_flags)
    row['identity'] = identity(output); row['result'] = result; row['status'] = 'snapshotting'; save(work,state)
    hide(owned(state,row))
    # Intermediate snapshots/evidence declare the actual directory used to apply.
    write_evidence(state,row['snapshot'],output.read_bytes());row['status']='verified' if contract_step is None else 'awaiting_contract_verification'
    save(work,state)
    return {**result, 'output':str(output), 'reused':False}


def cleanup(work):
    state = load(work)
    require_no_pending_attempt(state)
    require(state['status'] in ('active', 'finished', 'cleaned', 'cleaning'), 'Partial publication outcome; recover before cleanup')
    require(identity(state['source']) == state['source_identity'], 'Source changed; cleanup refused')
    if state['status'] == 'finished':
        check_delivered_pair(state)
    removed = []
    # Validate the entire exact list before deleting any path. No globs/recursion.
    paths = cleanup_paths(state)
    if state['status'] == 'active' or any(row['status'] != 'cleanup_pending' for row, _ in paths):
        if state['status'] == 'active':
            state['status'] = 'cleaning'
        # Record intent for the exact validated set before any file is removed.
        for row, _ in paths:
            row['status'] = 'cleanup_pending'
        save(work, state)
    for row, path in paths:
        if path is not None:
            require(identity(path) == row['identity'], 'Temporary replaced during cleanup; retain file')
            path.unlink()
            removed.append(str(path))
        row['status'] = 'cleaned'
    stopped_run = state['status'] == 'cleaning'
    if stopped_run:
        state['status'] = 'cleaned'
    if paths or stopped_run:
        save(work, state)
    return {'removed': removed, 'retained_unknown_files': True}


def finish(work, basename=None, changes=None, *, accept_partial=None, render_preview=False):
    """Publish with source-derived naming; explicit names are legacy-only.

    Use finish(work, changes=text) for the ordinary and contracted route.
    The old finish(work, basename, text) form remains for uncontracted runs.
    """
    require(type(render_preview) is bool, 'render_preview must be boolean')
    check(work); state=load(work)
    require_no_pending_attempt(state)
    require(state['status']=='active' and state['stages'], 'Active run with a verified stage required')
    require(isinstance(changes,str) and changes.strip(), 'Human semantic changes report required')
    require('contract' not in state or basename is None, 'Contracted runs require automatic delivery naming; omit basename')
    if basename is None:
        # Preserve dots and Unicode, but do not stack a previous delivery suffix.
        stem=re.sub(r'(?:_beautified(?:_[0-9]+)?)+$', '', Path(state['source']).stem, flags=re.IGNORECASE)
        number=1
        while True:
            package=Path(state['source_root'])/(stem+'_beautified'+('' if number==1 else '_'+str(number))+'.lgp')
            report=package.with_suffix('.changes.md')
            if all(str(path) not in protected(state) and not os.path.lexists(path) for path in (package,report)):break
            number+=1
    else:
        require(isinstance(basename,str) and Path(basename).name == basename and '/' not in basename and '\\' not in basename and ':' not in basename and basename.lower().endswith('.lgp'), 'Final basename must be a local free .lgp name')
        package=Path(state['source_root'])/basename;report=package.with_suffix('.changes.md')
    require(all(path.resolve()==path and str(path) not in protected(state) and not os.path.lexists(path) for path in (package,report)), 'Refuse to overwrite source/final/report/plan or follow a link')
    last=state['stages'][-1]; temporary=owned(state,last)
    contract_check=None
    if 'contract' in state:
        contract_check=check_contract(state,temporary)
        # A generic partial-delivery basis cannot authorize extra own modules.
        # Expanded ranges must be declared and validated in the original goal.
        require('retained_source_context' in state['contract'] or not any(row.get('metric')=='module_count' and row['actual']>row['max'] for row in contract_check['quality']['violations']),
                'MODULE_COUNT_USER_REQUEST_REQUIRED: declare the expanded range with explicit user_request_basis')
        source_context = contract_check.get('retained_source_context')
        if source_context is not None:
            require(source_context['structural_assessment']['valid'], 'RETAINED_SOURCE_CONTEXT_STRUCTURAL_GOAL_UNMET: ' + json.dumps(source_context['structural_assessment'], ensure_ascii=False))
            require(isinstance(accept_partial,str) and accept_partial.strip(), 'RETAINED_SOURCE_CONTEXT_PARTIAL_ACCEPTANCE_REQUIRED')
        preservation = contract_check.get('retained_inherited_preservation')
        if preservation is not None:
            require(preservation['structural_assessment']['valid'], 'RETAINED_INHERITED_STRUCTURAL_GOAL_UNMET: ' + json.dumps(preservation['structural_assessment'], ensure_ascii=False))
            require(isinstance(accept_partial, str) and accept_partial.strip(), 'RETAINED_INHERITED_PARTIAL_ACCEPTANCE_REQUIRED')
        covered = {(row['module'], row['id']) for row in preservation['covered_unknown_interfaces']} if preservation else set()
        require(not any(row.get('reason') in ('PORT_LIMIT_REQUIRED', 'PORT_LIMIT_UNVERIFIED') and not (
                    source_context and __import__('retained_source_context').pending_finding(row, source_context) or preservation and row.get('reason') == 'PORT_LIMIT_UNVERIFIED' and (row.get('module'), row.get('interface_id')) in covered)
                for row in contract_check['quality']['violations']),
                'PORT_LIMIT_REQUIRED: every own submodel/reference must satisfy the declared per-side max_ports; accept_partial cannot override this criterion')
        require(all(row['valid'] for row in contract_check['required_results']),
                'REQUIRED_RESULT_UNMET: ' + json.dumps([row for row in contract_check['required_results'] if not row['valid']], ensure_ascii=False))
        require(all(row['valid'] for row in contract_check['required_layouts']),
                'REQUIRED_LAYOUT_UNMET: ' + json.dumps([row for row in contract_check['required_layouts'] if not row['valid']], ensure_ascii=False))
        require('consumer_interface_goal' not in state['contract'] or contract_check['consumer_interface_goal_satisfied'], 'CARRIER_CONSUMER_INTERFACE_GOAL_UNMET: accept_partial cannot override missing routes')
        if state['contract'].get('consumer_interface_goal', {}).get('mode') == 'exact_consumer_fallback':
            require(not contract_check['missing_steps'], 'EXACT_CONSUMER_REQUIRED_STEPS_UNMET')
        if not contract_check['original_goal_achieved']:
            require(isinstance(accept_partial,str) and accept_partial.strip(),'MISSING_STEP_OR_ORIGINAL_GOAL_UNMET: '+json.dumps(contract_check,ensure_ascii=False))
            contract_check['accepted_partial_basis']=accept_partial
        state['completion_status']='completed_agreed_scope' if contract_check['original_goal_achieved'] else 'partial_original_goal'
        state['contract_check']=contract_check;save(work,state)
    cleanup_paths(state)
    attempt=len(state.get('preparations',[]))+1
    suffix='' if attempt==1 else '-'+str(attempt)
    check_name='final-check'+suffix+'.json';views_name='final-views'+suffix
    evidence_target(state,check_name,[str(package),str(report)])
    views=evidence_target(state,views_name,[str(package),str(report)]) if render_preview else None
    # Bundle-owned quality/render checks and receipt checks; apply already verified.
    scopes, notes, regular, common, profiles, compact_notes = final_requirements(
        state, with_layout_profiles=True, with_compact_notes=True)
    final = quality.final_check(temporary, required_notes=notes, required_scopes=scopes, regular_scopes=regular,
                                common_notes=common, layout_profiles=profiles, compact_notes=compact_notes)
    if __import__('terminal_interfaces').requested(state):
        require(all(row['metrics']['adaptive']['fits_viewport'] for row in final.get('layout_profiles',[])), 'TERMINAL_INTERFACE_ADAPTIVE_VIEWPORT_UNMET')
    final['preview_status']='requested' if render_preview else 'not_requested'
    final['structure_results']=[{key:row['result'][key] for key in ('structure_goal','selected_scopes','affected_scopes','requested_goal_satisfied','module_roots_satisfied','module_split_performed','remaining_raw_root_nodes')}
                                for row in state['stages'] if 'structure_goal' in row['result']]
    unverified=[row for row in state['dependencies'] if row.get('purpose')=='literal_data_file' and not row['verified']]
    if unverified:final['unavailable_checks'].append(str(len(unverified))+' literal data-file contexts are unverified (outside scope, missing or hash budget); runtime imports were not executed')
    preparation={'check':check_name,'status':'reserved',**({'views':views_name} if render_preview else {})}
    state.setdefault('preparations',[]).append(preparation)
    reserve_evidence(state,[check_name],[str(package),str(report)])
    write_evidence(state,check_name,json.dumps(final,ensure_ascii=False,indent=2).encode('utf8'))
    if render_preview:
        views.mkdir(exist_ok=False)
        preparation['directory_identity']=directory_identity(views);save(work,state)
        rendered=quality.render(temporary,views/'views',layout_profiles=profiles,compact_notes=compact_notes)
        preparation['render_directory_identity']=directory_identity(views/'views')
        preparation['rendered_files']={name:evidence_identity(views/'views'/name) for name in [*[row['file'] for row in rendered['rendered_views']],'index.html',rendered['render_manifest']]}
    preparation['status']='prepared';save(work,state)
    check(work);cleanup_paths(state)
    links=delivery(package,report)
    body=changes.rstrip()+'\n\n'+links['final_answer']+'\n\nИсходник сохранён; фактический относительный файловый контекст сохранён. Нативное открытие и выполнение сценария не проверены.\n'
    if contract_check is not None:body+='\nСтатус: '+state['completion_status']+'; исходная цель достигнута='+str(contract_check['original_goal_achieved']).lower()+'.\n'
    if contract_check is not None:body+='\n'+contract_check['quality']['module_plan_table']+'\n'
    if contract_check is not None and contract_check.get('retained_inherited_preservation'):
        body+='\nИсходный inherited-контекст сохранён точно; API, schema и физический port goal остаются непроверенными. Декомпозиция вне защищённых owners проверена отдельно; итог partial_original_goal.\n'
    if contract_check is not None and contract_check.get('retained_source_context'):
        body+='\nИсходные contexts и адреса сохранены; выполненная независимая декомпозиция проверена. Исходные caps/ROOT/module goals остаются pending; API/schema/runtime не подтверждены.\n'
        body+='\n'+json.dumps(contract_check['retained_source_context'],ensure_ascii=False,indent=2)+'\n'
    if final['structure_results']:
        body+='\nРезультаты структурных операций (полные пути областей сохранены в evidence final-check):\n'
        for result in final['structure_results']:
            body+='\n- '+result['structure_goal']+': выбранных областей '+str(len(result['selected_scopes']))+', новых областей '+str(len(result['affected_scopes'])-len(result['selected_scopes']))+'; requested_goal_satisfied='+str(result['requested_goal_satisfied']).lower()+', module_roots_satisfied='+str(result['module_roots_satisfied']).lower()+', module_split_performed='+str(result['module_split_performed']).lower()+'. remaining_raw_root_nodes='+json.dumps(result['remaining_raw_root_nodes'],ensure_ascii=False)+'.\n'
    if final['unavailable_checks']:body+='\nНедоступные проверки: '+ '; '.join(final['unavailable_checks'])+'\n'
    draft = report_draft_path(state)
    payload = body.replace('\n', os.linesep).encode('utf8')
    with draft.open('xb') as stream:
        owned_draft = os.fstat(stream.fileno())
        stream.write(payload)
    draft_identity = {'device': owned_draft.st_dev, 'inode': owned_draft.st_ino,
                      'sha256': hashlib.sha256(payload).hexdigest()}
    require(identity(draft) == draft_identity, 'Report draft replaced or changed; retain file')
    state.update(status='publishing', package=str(package), report=str(report),
                 report_draft=str(draft), report_identity=draft_identity)
    save(work, state)
    complete_publication(work, state)
    cleanup(work)
    final_check=check(work)
    return {'package_identity':state['package_identity'],'report_identity':state['report_identity'],'verified_stage_summaries':final_check['verified_stage_summaries'],**({'completion_status':state['completion_status'],'contract_check':contract_check} if contract_check is not None else {}),**links,'relative_context_preserved':True,'source_sha256':state['source_identity']['sha256'],'unavailable_checks':final['unavailable_checks'],'native_loginom_verified':False,'structure_results':final['structure_results']}


def delivery(package,report):
    package=str(Path(package).resolve());report=str(Path(report).resolve())
    package_link='[Пакет](<'+package+'>)';report_link='[Отчёт](<'+report+'>)'
    return {'package':package,'report':report,'package_link':package_link,'report_link':report_link,'final_answer':package_link+'\n\n'+report_link}


def required_notes(state):
    return final_requirements(state)[1]


def report_draft_path(state):
    attempt = len(state['preparations'])
    return Path(state['source_root']) / f".package-beautify-{state['run_id']}-r{attempt}.md"


def check_delivered_pair(state):
    require(identity(state['package']) == state['package_identity'] and
            identity(state['report']) == state['report_identity'], 'Final package/report changed')


def complete_publication(work, state):
    package = Path(state['package'])
    report = Path(state['report'])
    protected_paths = {state['source'], *(row['plan'] for row in state['stages'])}
    require(package.parent == Path(state['source_root']) and package.suffix.lower() == '.lgp' and
            report == package.with_suffix('.changes.md') and
            not {str(package), str(report)} & protected_paths, 'Partial final path escapes/aliases source or plan')

    temporary = owned(state, state['stages'][-1])
    report_identity = state.get('report_identity')
    draft = None
    if 'report_draft' in state:
        draft = report_draft_path(state)
        require(str(draft) == state['report_draft'] and str(draft) not in protected(state),
                'Report draft escapes registered run or aliases protected file')
        if os.path.lexists(draft):
            require(identity(draft) == report_identity, 'Report draft changed; retain file')
        else:
            draft = None
    if not os.path.lexists(report):
        require(draft is not None, 'Unknown/edited partial report; retain file')
        os.link(draft, report)
    require(report_identity is not None and identity(report) == report_identity,
            'Unknown/edited partial report; retain file')
    if draft is not None:
        require(identity(draft) == report_identity, 'Report draft changed; retain file')
        draft.unlink()

    if not os.path.lexists(package):
        os.link(temporary, package)
    package_identity = identity(package)
    require(package_identity == state['stages'][-1]['identity'],
            'Partial final identity differs from owned verified stage')
    # The final Windows filename and its temporary hard link share attributes.
    if os.name == 'nt':
        import ctypes
        attributes = ctypes.windll.kernel32.GetFileAttributesW(str(package))
        require(attributes != 0xFFFFFFFF and ctypes.windll.kernel32.SetFileAttributesW(str(package), attributes & ~2),
                'Cannot unhide final file')
    state.update(status='finished', package_identity=package_identity)
    save(work, state)


def recover(work):
    """Resume a publication or cleanup whose artifact identities were recorded."""
    check(work, publication=True)
    state = load(work)
    require_no_pending_attempt(state)
    publishing = state['status'] == 'publishing'
    unfinished_cleanup = state['status'] == 'finished' and any(
        row['status'] != 'cleaned' for row in state['stages'])
    recovered = state['status'] == 'finished' and state.get('publication_recovered') is True
    require(state['stages'] and (publishing or unfinished_cleanup or recovered),
            'Only known partial publication or its cleanup can recover')
    require(identity(state['source']) == state['source_identity'] and
            implementation_hash() == state['implementation'] and
            dependencies(state['source']) == state['dependencies'],
            'Source/implementation/dependencies changed; retain partial outcome')
    for row in state['stages']:
        require(beautify.file_hash(row['plan']) == row['plan_sha256'], 'Stage/plan changed during recovery')
    if publishing:
        require(all(row['status'] == 'verified' for row in state['stages']), 'Stage outcome changed during recovery')
        cleanup_paths(state)
        state['publication_recovered'] = True
        complete_publication(work, state)
    elif unfinished_cleanup and not recovered:
        state['publication_recovered'] = True
        save(work, state)
    cleanup(work)
    check(work)
    return {**delivery(state['package'], state['report']), 'recovered': True, 'relative_context_preserved': True}



def required_scopes(state):
    return final_requirements(state)[0]


def final_requirements(state, *, with_profiles=False, with_note_order=False, with_layout_profiles=False,
                       with_compact_notes=False):
    """Carry verified layout/note obligations through each later placement.
    Snapshots remain available after cleanup and retain the receipt bindings.
    """
    scopes=set(); notes={}; regular=set(); common={}; layout_profiles={}; previous=beautify.load(state['source'])[2]
    for row in state['stages']:
        validate_stage_evidence(state,row)
        require(beautify.file_hash(row['plan'])==row['plan_sha256'],'Plan hash changed; start a new run')
        plan=json.loads(Path(row['plan']).read_text(encoding='utf-8-sig'))
        current=beautify.load(Path(state['work'])/row['snapshot'])[2]
        before={(unit,scope):wf for unit,root in previous.items() for scope,wf in beautify.workflows(root).items()}
        after={(unit,scope):wf for unit,root in current.items() for scope,wf in beautify.workflows(root).items()}
        require(scopes<=before.keys(),'Required source layout scope missing')
        before_notes={(unit,scope,note.get('Guid')) for (unit,scope),wf in before.items() for note in wf.findall('Annotations/Item')}
        require(notes.keys()<=before_notes,'Required source note missing')
        placements={}; note_homes={}
        if plan['operation']=='structure':
            for proof in row['result'].get('boundary_splits', []):
                removed = {(proof['module'], identity) for identity in proof['removed_objects']}
                scopes.difference_update(removed); regular.difference_update(removed)
                common = {key: guid for key, guid in common.items() if key not in removed}
                layout_profiles = {key: profile for key, profile in layout_profiles.items() if key not in removed}
                placements.update({(proof['module'], item['from']): (proof['module'], item['to']) for item in proof['placements']})
                for item in proof['note_homes']:
                    old_scope, _, guid = item['from'].rpartition('/')
                    new_scope = item['to'].rpartition('/')[0]
                    note_homes[proof['module'], old_scope, guid] = (proof['module'], new_scope, guid)
            for proof in row['result'].get('transport_unwraps',[]):
                removed={(proof['module'],identity) for identity in proof['removed_objects']}
                scopes={key for key in scopes if key not in removed}
                regular.difference_update(removed)
                placements.update({(proof['module'],item['from']):(proof['module'],item['to']) for item in proof['lifted_nodes']})
            placements.update({(move['module'],move['from']):(move['module'],move['to'])
                               for move in row['result'].get('hierarchy_relocations',[])})
        if plan['operation']=='modules' and plan['moves']:
            integrations=dict(row['result']['integration_scopes'])
            for move in plan['moves']:
                unit=move['source_module']; guid=move['id']; target=row['result']['module_map'].get(move['target_module'])
                require(target in current,'Required relocation target module missing')
                original=beautify.find_guid(previous[unit].find('WorkFlow'),'Nodes',guid)
                require(original is not None,'Required relocation source model missing')
                if original.get('DisplayName')=='__Archive' or plan.get('destination_placement')=='root':destination=guid
                else:
                    require(target in integrations,'Required relocation integration scope missing')
                    destination=beautify.scoped(integrations[target],guid)
                placements[unit,guid]=(target,destination)
        if plan['operation']=='archive':
            for report in row['result']['archives']:
                placements.update({(report['module'],old):(report['module'],new) for old,new in report['relocation_map'].items()})
                scopes.add((report['module'],report['archive']))
            for module in plan['modules']:
                report=next((item for item in row['result']['archives'] if item['module']==module['id']),None)
                if report is not None:
                    for note in module['notes']:
                        scope,_,guid=note['id'].rpartition('/')
                        note_homes[module['id'],scope,guid]=(module['id'],report['archive'],guid)
        if plan['operation']=='archive':
            # Archive receipts preserve surviving/root and descendant XY. A
            # changed membership/note block cannot inherit canonical slots.
            def membership(wf):
                return [(tag,tuple(item.get('Guid') or item.get('__baseGuid') for item in wf.findall(tag+'/Item')))
                        for tag in (*beautify.NODE_CONTAINERS,*beautify.LINK_CONTAINERS,'Annotations')]
            regular={key for key in regular if relocate_scope(key,placements) in after and
                     membership(before[key])==membership(after[relocate_scope(key,placements)])}
            regular.update((item['module'],item['archive']) for item in row['result']['archives'] if (item['module'],item['archive']) not in before)
        def scope_membership(wf):
            return [(tag,tuple(item.get('Guid') or item.get('__baseGuid') for item in wf.findall(tag+'/Item')))
                    for tag in (*beautify.NODE_CONTAINERS,*beautify.LINK_CONTAINERS,'Annotations')]
        layout_profiles={relocate_scope(key,placements):profile for key,profile in layout_profiles.items()
                         if relocate_scope(key,placements) in after and key in before
                         and scope_membership(before[key])==scope_membership(after[relocate_scope(key,placements)])}
        scopes={relocate_scope(key,placements) for key in scopes}
        regular={relocate_scope(key,placements) for key in regular}
        common={relocate_scope(key,placements):guid for key,guid in common.items()}
        notes={note_homes.get(key,(*relocate_scope(key[:2],placements),key[2])): compact
               for key, compact in notes.items()}
        if plan['operation']=='structure':
            for module in plan['modules']:
                for spec in module['scopes']:layout_profiles.pop(relocate_scope((module['id'],spec['id']),placements),None)
        if plan['operation']=='modules' and plan['moves']:
            relaid={(unit,'') for unit in row['result']['changed_modules']} | {tuple(key) for key in row['result']['integration_scopes']} | {tuple(key) for key in row['result'].get('consumer_scopes',[])} | {tuple(key) for key in row['result'].get('carrier_scopes',[])}
            layout_profiles={key:profile for key,profile in layout_profiles.items() if key not in relaid}
        if plan['operation']=='structure':
            # Whole existing model moves carry all descendant scope obligations.
            for module in plan['modules']:
                for spec in module['scopes']:
                    paths={}
                    def walk(groups,parent=()):
                        for group in groups:
                            path=parent+(group['id'],); paths[group['id']]=path
                            walk(group.get('groups',[]),path)
                    walk(spec['groups'])
                    for note in spec['notes']:
                        scope,_,guid=note['id'].rpartition('/')
                        destination=spec['id']
                        if note['group'] is not None:
                            path=paths[note['group']]
                            destination='/'.join([part for part in (spec['id'],*(quality.group_guid(plan,module['id'],spec['id'],path[:depth]) for depth in range(1,len(path)+1))) if part])
                        note_homes[module['id'],scope,guid]=(module['id'],destination,guid)
            notes={note_homes.get(key,key): compact for key, compact in notes.items()}
            # A verified whole-model relocation preserves its original child
            # workflows, including native implicit service-node positions.
            # Carry earlier obligations above, but impose new layout only on
            # scopes actually selected/created by this structure stage.
            carried={relocate_scope(key,placements) for key in before
                     if any(key[0]==move['module'] and (key[1]==move['from'] or key[1].startswith(move['from']+'/'))
                            for move in row['result'].get('hierarchy_relocations',[]))}
            selected={relocate_scope((module['id'],spec['id']),placements)
                      for module in plan['modules'] for spec in module['scopes']}
            affected={tuple(scope) for scope in row['result']['affected_scopes']}-(carried-selected)
            scopes.update(affected)
            regular.update(affected)
        if plan['operation']=='modules' and plan['moves']:
            scopes.update((unit,'') for unit in row['result']['changed_modules'])
            scopes.update(tuple(scope) for scope in row['result']['integration_scopes'])
            scopes.update(tuple(scope) for scope in row['result'].get('consumer_scopes',[]))
            scopes.update(tuple(scope) for scope in row['result'].get('carrier_scopes',[]))
            regular.update((unit,'') for unit in row['result']['changed_modules'])
            regular.update(tuple(scope) for scope in row['result']['integration_scopes'])
            regular.update(tuple(scope) for scope in row['result'].get('consumer_scopes',[]))
            regular.update(tuple(scope) for scope in row['result'].get('carrier_scopes',[]))
        if plan['operation']=='editorial':
            for module in plan['modules']:
                if 'layout' in plan:
                    import adaptive_layout
                    adaptive_layout.require_profile(plan['layout'])
                for scope in module.get('layouts',[]):
                    key=module['id'],scope
                    if 'layout' in plan:layout_profiles[key]=plan['layout']
                    else:layout_profiles.pop(key,None)
                scopes.update((module['id'],scope) for scope in module.get('layouts',[]))
                regular.update((module['id'],scope) for scope in module.get('layouts',[]))
                common.update({(module['id'],item['scope']):item['note'].rpartition('/')[2] for item in module.get('coverage',[])})
                for note in module.get('notes',[]):
                    identity=beautify.scoped(note['scope'],note['id'])
                    for source in note.get('sources',[identity] if note['action']!='add' else []):
                        scope,_,guid=source.rpartition('/')
                        notes.pop((module['id'],scope,guid),None)
                    notes[module['id'],note['scope'],note['id']] = plan.get('note_presentation') == 'compact'
        require(scopes<=after.keys(),'Required final layout scope missing after relocation')
        after_notes={(unit,scope,note.get('Guid')) for (unit,scope),wf in after.items() for note in wf.findall('Annotations/Item')}
        require(notes.keys()<=after_notes,'Required final note missing after relocation')
        # A note moved away from its documented scope no longer chooses that
        # scope's common block. Whole-scope placements carry its GUID above.
        common={key:guid for key,guid in common.items() if key in after and (key[0],key[1],guid) in after_notes}
        previous=current
    layout_profiles={key:profile for key,profile in layout_profiles.items() if key in regular}
    result=(sorted(scopes),sorted(notes))
    if with_profiles or with_layout_profiles:
        result=(*result,sorted(regular))
    if with_note_order or with_layout_profiles:
        result=(*result,common)
    if with_layout_profiles:
        result=(*result,layout_profiles)
    if with_compact_notes:
        result=(*result,{key for key, compact in notes.items() if compact})
    return result


def relocate_scope(key,placements):
    candidates=[(old,new) for old,new in placements.items() if key[0]==old[0] and (key[1]==old[1] or key[1].startswith(old[1]+'/'))]
    if not candidates:return key
    old,new=max(candidates,key=lambda item:len(item[0][1]))
    return new[0],new[1]+key[1][len(old[1]):]


def main():
    parser=argparse.ArgumentParser(description=__doc__); commands=parser.add_subparsers(dest='command',required=True)
    begin_parser=commands.add_parser('begin'); begin_parser.add_argument('source'); begin_parser.add_argument('work');begin_parser.add_argument('--contract')
    stage_parser=commands.add_parser('stage'); stage_parser.add_argument('work'); stage_parser.add_argument('plan');stage_parser.add_argument('--design');stage_parser.add_argument('--step');stage_parser.add_argument('--correction-basis')
    for flag in ('allow-module-split','allow-archive-relocation','allow-destructive-note-rework','allow-dependency-access-change'): stage_parser.add_argument('--'+flag,action='store_true')
    finish_parser=commands.add_parser('finish'); finish_parser.add_argument('work');finish_parser.add_argument('basename',nargs='?',help='legacy explicit name (uncontracted runs only)');finish_parser.add_argument('changes',help='path to nonempty semantic changes report');finish_parser.add_argument('--accept-partial');finish_parser.add_argument('--render-preview',action='store_true')
    for command in ('check','cleanup','recover'): commands.add_parser(command).add_argument('work')
    for subparser in commands.choices.values():
        subparser.add_argument('--compact',action='store_true');subparser.add_argument('--report')
    args=parser.parse_args()
    stream=None
    try:
        if args.compact and not args.report:raise ValueError('--compact requires --report')
        if args.report:
            import cli_reports
            stream=cli_reports.reserve(args.report,[getattr(args,'source',None),getattr(args,'plan',None),getattr(args,'contract',None),getattr(args,'design',None),getattr(args,'changes',None),str(Path(args.work)/'run.json')],compact_output=args.compact)
        if args.command=='begin': result=begin(args.source,args.work,contract=json.loads(Path(args.contract).read_text(encoding='utf-8-sig'),object_pairs_hook=beautify.unique_keys) if args.contract else None)
        elif args.command=='stage': result=stage(args.work,args.plan,design_path=args.design,step_id=args.step,correction_basis=args.correction_basis,**{key:getattr(args,key) for key in ('allow_module_split','allow_archive_relocation','allow_destructive_note_rework','allow_dependency_access_change') if getattr(args,key)})
        elif args.command=='finish': result=finish(args.work,args.basename,Path(args.changes).read_text(encoding='utf8'),accept_partial=args.accept_partial,render_preview=args.render_preview)
        elif args.command=='check': result=check(args.work)
        elif args.command=='recover': result=recover(args.work)
        else: result=cleanup(args.work)
        if stream:
            stream.write(json.dumps(result,ensure_ascii=False,indent=2));stream.close()
        sys.stdout.reconfigure(encoding='utf8');print(cli_reports.encoded(cli_reports.compact(result,args.report,{'phase':'execution_audit'})).decode('utf8') if args.compact else json.dumps(result,ensure_ascii=False,indent=2));return 2 if result.get('valid') is False else 0
    except (ValueError,OSError,KeyError,json.JSONDecodeError) as error:
        if args.compact and stream is not None and stream.closed and 'result' in locals():
            print(json.dumps({'valid':False,'status':'reporting_failed_after_known_result','diagnostic':str(error)[:384],'report':args.report,'next_action':'Check registered state; do not blindly retry.'},ensure_ascii=False));return 2
        if args.compact and stream and not stream.closed:
            failure={'valid':False,'diagnostic':str(error),'diagnostic_data':getattr(error,'diagnostic',None)}
            stream.write(json.dumps(failure,ensure_ascii=False));stream.close()
            print(cli_reports.encoded(cli_reports.compact(failure,args.report,{'phase':'execution_audit'})).decode('utf8'));return 2
        if stream and not stream.closed:stream.close()
        print('package-beautify run: '+(str(error)[:512] if args.compact else str(error)),file=sys.stderr);return 2


if __name__=='__main__': raise SystemExit(main())
