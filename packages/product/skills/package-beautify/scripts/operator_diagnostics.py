"""Source-bound pre-apply refusals; text is presentation, never authority."""
import copy
import hashlib
import json

import beautify


def digest(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode('utf8')).hexdigest()


def witness(module, identity, node):
    return {'module':module,'scope':identity.rpartition('/')[0],'id':identity,'xml_path':node.getroottree().getpath(node),
            'xml_sha256':hashlib.sha256(beautify.serialize(node)).hexdigest()}


def evidence(code, source_sha256, plan, witnesses):
    return {'schema':'package-beautify-preapply-diagnostic-1','code':code,'phase':'pre_apply',
            'operation':plan['operation'],'source_sha256':source_sha256,'plan_sha256':digest({key:value for key,value in plan.items() if key!='version'}),
            'affected_scopes':[list(key) for key in sorted({(row['module'],row['scope']) for row in witnesses})],
            'witnesses':copy.deepcopy(witnesses)}


class Refusal(ValueError):
    def __init__(self, message, diagnostic):
        super().__init__(message)
        self.diagnostic=copy.deepcopy(diagnostic)
