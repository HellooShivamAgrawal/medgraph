"""Keep the original transport, including the budget guard, for both case studies.
Supply the same provider preference list for every trial. The original experiment
is frozen on a single endpoint and must remain reproducible independently.
"""
from tool_models import Router

ORDER={"openai/gpt-oss-20b":["CoreWeave"],"openai/gpt-oss-120b":["DeepInfra"]}

class OrderedEndpoints:
    def __init__(self, http):
        self.http=http

    def post(self, url, *, json, headers):
        prefs=json["provider"]
        prefs.update(only=ORDER[json["model"]])
        return self.http.post(url,json=json,headers=headers)

class ClinicalRouter(Router):
    def __init__(self,prior):
        super().__init__(prior)
        self.client=OrderedEndpoints(self.client)

