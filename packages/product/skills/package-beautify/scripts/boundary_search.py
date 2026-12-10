"""Bounded, read-only candidate search for the native boundary-split operator.

Heuristics rank ownership partitions, never prove them. Only a fresh call to
the boundary-split verifier can accept a candidate. Failure to find one is unresolved
within these bounds, including when this operator's native context has a barrier.
"""
from collections import defaultdict
import heapq

import beautify
import boundary_split


MAX_BLOCKS = 128
MAX_LINKS = 8192
MAX_STATES = 8192
BEAM_WIDTH = 8


def _canonical(groups):
    return tuple(sorted(tuple(sorted(group)) for group in groups if group))


def _topological(blocks, edges):
    owner = {node: i for i, block in enumerate(blocks) for node in block}
    graph = {i: set() for i in range(len(blocks))}
    indegree = dict.fromkeys(graph, 0)
    for a, _, b, _ in edges:
        if a in owner and b in owner and owner[a] != owner[b]:
            graph[owner[a]].add(owner[b])
    for targets in graph.values():
        for target in targets:
            indegree[target] += 1
    ready = [i for i in graph if not indegree[i]]
    heapq.heapify(ready)
    result = []
    while ready:
        current = heapq.heappop(ready)
        result.append(current)
        for target in sorted(graph[current]):
            indegree[target] -= 1
            if not indegree[target]:
                heapq.heappush(ready, target)
    if len(result) != len(blocks):
        raise ValueError('SEARCH_CONTRACTED_GRAPH_CYCLE')
    return result


def _blocks(nodes, edges):
    """Contract all consumers of each exposed input, transitively, without clones."""
    parents = {node: node for node in nodes}
    def find(node):
        while parents[node] != node:
            parents[node] = parents[parents[node]]
            node = parents[node]
        return node
    consumers = defaultdict(list)
    for a, p, b, _ in edges:
        if a == beautify.GUID_INPUT_NODE and b in parents:
            consumers[p].append(b)
    for recipients in consumers.values():
        homes = sorted({find(node) for node in recipients})
        for home in homes[1:]:
            parents[home] = homes[0]
    groups = defaultdict(list)
    for node in sorted(nodes):
        groups[find(node)].append(node)
    return _canonical(groups.values())


def _cost(groups, edges):
    """Port/cut estimates only; schema, context and inverse proof stay native."""
    owners = {node: i for i, group in enumerate(groups) for node in group}
    incoming = [set() for _ in groups]
    outgoing = [set() for _ in groups]
    for a, p, b, q in edges:
        source = owners.get(a)
        target = owners.get(b)
        if source is None and target is not None:
            incoming[target].add(('original', p))
        elif target is None and source is not None:
            outgoing[source].add(('original', q))
        elif source is not None and source != target:
            incoming[target].add(('cut', a, p))
            outgoing[source].add(('cut', a, p))
    overflow = [max(0, len(ports) - 4) for ports in incoming + outgoing]
    return (sum(overflow), max(overflow, default=0),
            sum(len(ports) for ports in incoming + outgoing),
            max(map(len, groups), default=0), groups)


def _candidates(blocks, edges, max_parts, state_limit, stats):
    """Polynomial seeds and a capped merge beam, interleaved by part count.

    At most one initial bipartition precedes the multi-part phase. Thus even a
    two-candidate budget can reach three parts; no exhaustive bipartition phase
    can consume the default budget. State limits include seed proposals.
    """
    order = _topological(blocks, edges)
    pools = defaultdict(list)
    seen = set()
    def offer(groups):
        key = _canonical(groups)
        if key in seen:
            return False
        if stats['explored_states'] >= state_limit:
            stats['state_limit_reached'] = True
            return False
        seen.add(key)
        stats['explored_states'] += 1
        if 2 <= len(key) <= max_parts:
            pools[len(key)].append(key)
        return True
    count = len(blocks)
    # Balanced topological slices, plus an isolated preparation prefix followed
    # by balanced branches. These work for any node identity or module size.
    for parts in range(2, min(max_parts, count) + 1):
        offer([tuple(node for index in order[count * i // parts:count * (i + 1) // parts]
                     for node in blocks[index]) for i in range(parts)])
        for prefix in range(1, min(count - parts + 2, 9)):
            rest = order[prefix:]
            offer([tuple(node for index in order[:prefix] for node in blocks[index])] +
                  [tuple(node for index in rest[len(rest) * i // (parts - 1):len(rest) * (i + 1) // (parts - 1)]
                         for node in blocks[index]) for i in range(parts - 1)])
    initial = _canonical(blocks)
    beam = [initial]
    offer(initial)
    while beam and len(beam[0]) > 2 and stats['explored_states'] < state_limit:
        neighbors = []
        for groups in beam:
            # Adjacent pairs ensure progress even in large disconnected DAGs;
            # small states also explore nonadjacent branch affinity merges.
            owners = {node: i for i, group in enumerate(groups) for node in group}
            affinity = defaultdict(int)
            streams = defaultdict(set)
            for a, p, b, _ in edges:
                if a in owners and b in owners and owners[a] != owners[b]:
                    affinity[tuple(sorted((owners[a], owners[b])))] += 1
                    streams[a, p].add(owners[b])
            for targets in streams.values():
                ordered = sorted(targets)
                for i, j in zip(ordered, ordered[1:]):
                    affinity[i, j] += 1
            adjacent = [(i, i + 1) for i in range(len(groups) - 1)]
            ranked = sorted(affinity, key=lambda pair: (-affinity[pair], pair))
            # No scoring of uncounted speculative states. Alternate adjacency
            # and stream affinity before the fixed 32-neighbor bound.
            pairs = []
            for i in range(max(len(adjacent), len(ranked))):
                for choices in (ranked, adjacent):
                    if i < len(choices) and choices[i] not in pairs:
                        pairs.append(choices[i])
                if len(pairs) >= 32:
                    break
            for i, j in pairs[:32]:
                candidate = _canonical([g for k, g in enumerate(groups) if k not in (i, j)] + [groups[i] + groups[j]])
                if offer(candidate):
                    neighbors.append(candidate)
                if stats['explored_states'] >= state_limit:
                    stats['state_limit_reached'] = True
                    break
            if stats['state_limit_reached']:
                break
        beam = sorted(neighbors, key=lambda groups: _cost(groups, edges))[:BEAM_WIDTH]
    for rows in pools.values():
        rows.sort(key=lambda groups: _cost(groups, edges))
    if pools[2]:
        yield pools[2].pop(0)
    sizes = list(range(3, max_parts + 1)) + [2]
    while any(pools.values()):
        for parts in sizes:
            if pools[parts]:
                yield pools[parts].pop(0)


def search(source, module, id, *, max_candidates=128, max_parts=6, source_sha256=None):
    """Return a JSON report and, on acceptance, an unapplied backend plan.

    max_candidates counts native validations (1..4096); max_parts is 2..32.
    At most 128 ownership blocks, 8192 links and min(8192, max(64,
    max_candidates*32)) proposed states are explored. An optional expected source
    hash rejects stale callers. Unexpected exceptions propagate as bugs.
    """
    for name, value, lower, upper in [('max_candidates', max_candidates, 1, 4096),
                                       ('max_parts', max_parts, 2, 32)]:
        if type(value) is not int or not lower <= value <= upper:
            raise ValueError(name + ' must be an integer from ' + str(lower) + ' to ' + str(upper))
    if not isinstance(module, str) or not module or not isinstance(id, str) or not id:
        raise ValueError('SEARCH_UNKNOWN_IDENTITY')
    before = beautify.file_hash(source)
    if source_sha256 is not None and source_sha256 != before:
        raise ValueError('SEARCH_STALE_SOURCE')
    infos, data, roots = beautify.load(source)
    if beautify.file_hash(source) != before:
        raise ValueError("SEARCH_STALE_SOURCE")
    import planning_feasibility
    import run_manager
    planning_conditions=planning_feasibility.inspect(roots,data,source_sha256=before,
        implementation_sha256=run_manager.implementation_hash())
    if module not in roots:
        raise ValueError('SEARCH_UNKNOWN_MODULE')
    scope, _, guid = id.rpartition('/')
    parent = beautify.workflows(roots[module]).get(scope)
    node = beautify.find_guid(parent, 'Nodes', guid) if parent is not None else None
    if node is None:
        raise ValueError('SEARCH_UNKNOWN_NODE')
    state_limit = min(MAX_STATES, max(64, max_candidates * 32))
    result = {'status': 'unresolved', 'actual': False, 'module': module, 'id': id,
              'planning_conditions':planning_conditions,
              'scope': scope, 'source_sha256_before': before,
              'source_sha256_after': None, 'native_context': 'unchecked',
              'operator': 'boundary_split', 'accepted_plan': None, 'attempt_count': 0,
              'attempts': [], 'reasons': {}, 'budget_exhausted': False,
              'explored_states': 0, 'state_limit_reached': False,
              'limits': {'max_candidates': max_candidates, 'max_parts': max_parts,
                         'max_states': state_limit, 'max_blocks': MAX_BLOCKS, 'max_links': MAX_LINKS}}
    def reason(value):
        result['reasons'][value] = result['reasons'].get(value, 0) + 1
    def finish():
        result['source_sha256_after'] = beautify.file_hash(source)
        if result['source_sha256_after'] != before:
            result['status'] = 'source_changed'
            result['accepted_plan'] = None
            reason('SEARCH_SOURCE_CHANGED')
        return result
    snapshot = boundary_split._SourceSnapshot.from_loaded(before, infos, data, roots)
    try:
        boundary_split.guard_tree(node, snapshot.index, module, id)
        inner, ports = boundary_split.native(node)
    except ValueError as error:
        result['native_context'] = 'barrier'
        reason(str(error))
        return finish()
    result['native_context'] = 'passed'
    if max(map(len, ports.values())) <= 4:
        reason('SPLIT_WIDE_BOUNDARY_REQUIRED')
        return finish()
    nodes = [atom.get('Guid') for atom in inner.findall('Nodes/Item')]
    edges = sorted(beautify.endpoints(link) for link in inner.findall('Links/Item'))
    blocks = _blocks(nodes, edges)
    result['ownership_blocks'] = [list(block) for block in blocks]
    if len(blocks) > MAX_BLOCKS or len(edges) > MAX_LINKS:
        reason('SEARCH_GRAPH_LIMIT')
        return finish()
    notes = sorted(beautify.scoped(id, note.get('Guid')) for note in inner.findall('Annotations/Item'))
    try:
        candidates = _candidates(blocks, edges, max_parts, state_limit, result)
        for groups in candidates:
            if result['attempt_count'] >= max_candidates:
                result['budget_exhausted'] = True
                break
            plan = {'operation': 'boundary_split', 'source_sha256': before,
                    'boundary_splits': [{'module': module, 'id': id, 'parts': [
                        {'id': 'part-' + str(i + 1), 'name': 'Part ' + str(i + 1),
                         'members': [beautify.scoped(id, member) for member in group],
                         'notes': notes if i == 0 else []}
                        for i, group in enumerate(groups)]}]}
            result['attempt_count'] += 1
            row = {'part_count': len(groups), 'members': [list(group) for group in groups]}
            result['attempts'].append(row)
            try:
                boundary_split._validate_snapshot(plan, snapshot)
            except ValueError as error:
                row['reason'] = str(error)
                reason(str(error))
                if beautify.file_hash(source) != before:
                    break
                continue
            row['reason'] = 'validated'
            result['status'] = 'accepted'
            result['accepted_plan'] = plan
            break
    except ValueError as error:
        # Only graph-generation guard failures are expected here. Native
        # candidate failures are recorded above, with unexpected bugs exposed.
        if str(error) != 'SEARCH_CONTRACTED_GRAPH_CYCLE':
            raise
        reason(str(error))
    if result['status'] == 'unresolved':
        reason('SEARCH_BUDGET_EXHAUSTED' if result['budget_exhausted'] else 'SEARCH_NO_VALIDATED_CANDIDATE')
    return finish()
