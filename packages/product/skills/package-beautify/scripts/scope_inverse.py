"""Private transient ACTUAL inverse transport; never serialized authority."""
import copy
import hashlib
import json
import beautify

_SEAL=object()


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':')).encode()).hexdigest()


def roots_digest(roots):
    return hashlib.sha256(repr([(name,beautify.normalized(root)) for name,root in sorted(roots.items())]).encode()).hexdigest()


class _Packet:
    def __init__(self, source, output, plan, roots, scopes):
        self.seal=_SEAL
        self.source=beautify.file_hash(source);self.output=beautify.file_hash(output)
        self.plan=digest(plan);self.roots=copy.deepcopy(roots);self.scopes=frozenset(scopes)
        self.roots_sha256=roots_digest(self.roots)


def mint(source,output,plan,roots,scopes):
    return _Packet(source,output,plan,roots,scopes)


def read(packet,source,output,plan,scopes):
    if (type(packet) is not _Packet or packet.seal is not _SEAL or packet.source!=beautify.file_hash(source)
        or packet.output!=beautify.file_hash(output) or packet.plan!=digest(plan)
        or packet.scopes!=frozenset(scopes) or roots_digest(packet.roots)!=packet.roots_sha256):
        raise ValueError('SCOPE_INVERSE_BINDING_CHANGED')
    return copy.deepcopy(packet.roots)
