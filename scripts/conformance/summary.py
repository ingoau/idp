"""Per-module results of conformance-suite plans, with the message of every failure/warning.

    python3 scripts/conformance/summary.py <plan-id>...   (ids are in the run output: plan-detail.html?plan=<id>)
"""
import json, os, ssl, sys, urllib.request

BASE = os.environ.get("CONFORMANCE_SERVER", "https://localhost.emobix.co.uk:8443/").rstrip("/") + "/api"
ctx = ssl._create_unverified_context()  # the suite's local nginx uses a self-signed certificate
get = lambda p: json.load(urllib.request.urlopen(BASE + p, context=ctx))

for plan in sys.argv[1:]:
    pl = get(f"/plan/{plan}")
    counts = {}
    print(f"{pl['planName']} ({plan})")
    for m in pl["modules"]:
        for iid in m.get("instances", [])[-1:]:
            result = get(f"/info/{iid}").get("result")
            counts[result] = counts.get(result, 0) + 1
            print(f"  {result!s:12} {m['testModule']}  {iid}")
            if result not in ("PASSED", "SKIPPED", "REVIEW"):
                for e in get(f"/log/{iid}"):
                    if e.get("result") in ("FAILURE", "WARNING"):
                        print(f"      {e['result']}: {e.get('src')}: {str(e.get('msg'))[:200]}")
    print("  " + ", ".join(f"{k}: {v}" for k, v in sorted(counts.items())))
