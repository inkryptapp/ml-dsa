"""Extracts the three composite test cases of RFC 10073 Appendix E used by the demo.

Usage: python3 -I extract-vectors.py rfc10073.txt vectors.json
"""
import json
import re
import sys

IDS = [
    "id-MLDSA44-ECDSA-P256-SHA256",
    "id-MLDSA65-ECDSA-P256-SHA512",
    "id-MLDSA87-ECDSA-P384-SHA512",
]
text = open(sys.argv[1], encoding="utf-8-sig").read()
start = text.index('   {\n   "m": "')
body = text[start : text.index("\nAcknowledgements", start)]
document, _ = json.JSONDecoder().raw_decode(re.sub(r"\n\s*", "", body).strip())
cases = {test["tcId"]: test for test in document["tests"]}
fields = ("tcId", "pk", "sk", "s", "sWithContext")
json.dump(
    {
        "m": document["m"],
        "ctx": document["ctx"],
        "tests": [{field: cases[name][field] for field in fields} for name in IDS],
    },
    open(sys.argv[2], "w"),
    indent=2,
)
