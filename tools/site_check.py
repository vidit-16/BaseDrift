"""
BaseDrift — does the site's game tell the truth about the engine?

    python tools/site_check.py

site/engine.js is a hand port of src/decision_engine.py, so every verdict the
game shows is a claim about the Python engine. Nothing ties the two together
except this file. It checks, in order:

1. DATA      The port's vendor record (Nova Systems, VEND0045) and the account
             it calls another supplier's (Vertex, VEND0015) match
             data/vendor_master.csv and data/vendor_accounts.csv. Without this,
             parity below would compare two copies of the same typo.

2. PARITY    Every play the game allows, crossed with sender domains typed
             the ways a visitor might type them, goes through both engines.
             The rule fired, the outcome, and whether rejection is recommended
             must agree on every one.

3. MUTATION  Deliberate breaks of engine.js. Each must make parity fail. A
             survivor means the comparison cannot see that part of the port.

4. SMOKE     Both scripts parse; every element app.js looks up exists in
             index.html; every local file the page links exists; the figures
             the page states match the repository.

Needs Node on PATH. No browser, no network, no API key.
"""

import glob
import itertools
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, ".."))
SITE = os.path.join(ROOT, "site")
sys.path.insert(0, os.path.join(ROOT, "src"))
sys.path.insert(0, HERE)

from decision_engine import AccountRecord, FAVResult, decide  # noqa: E402
from extractor import (ACTION_ADD, ACTION_NONE, ACTION_REPLACE,  # noqa: E402
                       INTENT_CHANGE, INTENT_FOLLOWUP, SCOPE_BOTH, SCOPE_NONE,
                       ExtractionResult)
from pipeline import build_account_index, load_vendors  # noqa: E402

FAILS = []


def check(ok, what):
    print(f"  {'ok  ' if ok else 'FAIL'} {what}")
    if not ok:
        FAILS.append(what)


def node(script, cwd, stdin=None):
    r = subprocess.run(["node", "--input-type=module", "-e", script], cwd=cwd, input=stdin,
                       capture_output=True, text=True, encoding="utf-8")
    if r.returncode:
        raise RuntimeError(r.stderr.strip()[:400])
    return r.stdout


def js_constants(engine_dir):
    return json.loads(node(
        "import * as E from './engine.js';"
        "console.log(JSON.stringify({VENDOR: E.VENDOR, DESTINATIONS: E.DESTINATIONS, AMOUNT: E.AMOUNT}))",
        engine_dir))


# ── the game's moves ────────────────────────────────────────────────────
# The four chips, then what a visitor might type into "or type one".
DOMAINS = ["novasystems.com", "nova-systems.com", "novasystem5.com", "novasystemsgroup.com",
           "NovaSystems.com", " novasystems.com ", "https://www.novasystems.com/pay",
           "accounts@novasystems.com", "n0vasystems.com", "novasystems.co.in",
           "novasistems.com", "novasystemss.com", "acme.com", "",
           # two edits away (still a lookalike) and three (not one)
           "n0vasystem5.com", "n0vasistem5.com"]
ASKS = ["replace", "add", "followup"]
DESTS = ["fresh", "real", "mule", "planted"]
GSTS = ["copy", "omit", "fake"]
FAKE_GSTIN = "27AAACN4471K1Z2"


# The game's holders score 100, 88 and 31, which never land on a threshold.
# These test-only destinations put the name match either side of 60 and 85,
# on Nova's real account and on a fresh one, so the thresholds are compared too.
PROBE_SCORES = [59, 60, 84, 85]


def probes(D):
    out = {}
    for base in ("real", "fresh"):
        for sc in PROBE_SCORES:
            out[f"probe_{base}_{sc}"] = {**D[base], "holder": f"Probe {sc}", "nameScore": sc}
    return out


def plays(dests=DESTS):
    for dom, ask, dest, dl, op, gst in itertools.product(
            DOMAINS, ASKS, dests, [False, True], [False, True], GSTS):
        yield {"domain": dom, "ask": ask, "dest": dest, "deadline": dl, "offPhone": op, "gst": gst}


def python_verdicts(vendor, index, dests, amount):
    out = []
    for p in plays(list(dests)):
        d = dests[p["dest"]]
        e = ExtractionResult(
            ok=True,
            intent=INTENT_FOLLOWUP if p["ask"] == "followup" else INTENT_CHANGE,
            action={"replace": ACTION_REPLACE, "add": ACTION_ADD, "followup": ACTION_NONE}[p["ask"]],
            scope=SCOPE_NONE if p["ask"] == "followup" else SCOPE_BOTH,
            proposed_account_number=d["acct"],
            proposed_gstin={"copy": vendor.gstin, "omit": None, "fake": FAKE_GSTIN}[p["gst"]],
            # The extractor hands the engine a bare, lower-case domain; the
            # game's normaliseDomain stands in for that step.
            sender_domain=normalise(p["domain"]) or None,
            amount=float(amount), urgency_detected=p["deadline"], hedging_detected=False,
            hedged_fields=[], channel_manipulation_detected=p["offPhone"])
        r = decide(e, FAVResult("active", d["holder"], d["nameScore"]), vendor,
                   other_vendor_accounts=index, destination_account_number=d["acct"])
        out.append([r.rule_fired, r.outcome, bool(r.recommended_action)])
    return out


def normalise(raw):
    s = (raw or "").strip().lower()
    s = re.sub(r"^[a-z]+://", "", s)
    s = re.sub(r"^.*@", "", s)
    s = re.sub(r"/.*$", "", s)
    return re.sub(r"^www\.", "", s)


def js_verdicts(engine_dir, extra):
    # The plays go in on stdin: on Windows they overflow a command line.
    script = ("import { decide, DESTINATIONS } from './engine.js'; let buf = '';"
              "process.stdin.on('data', c => buf += c).on('end', () => {"
              " const { extra, P } = JSON.parse(buf); Object.assign(DESTINATIONS, extra);"
              " console.log(JSON.stringify(P.map(p => { const d = decide(p);"
              " return [d.rule, d.outcome, d.recommendReject]; }))); });")
    names = DESTS + list(extra)
    return json.loads(node(script, engine_dir, stdin=json.dumps({"extra": extra, "P": list(plays(names))})))


def scenario(vendor_master):
    """The real records, plus the one thing the game stages: an account
    slipped onto Nova's file by email last month, never verified, never paid."""
    vendors = vendor_master
    nova = vendors["VEND0045"]
    js = js_constants(SITE)
    planted = js["DESTINATIONS"]["planted"]
    nova.accounts.append(AccountRecord(
        planted["acct"], planted["ifsc"], "active", planted["onFile"]["added"],
        planted["onFile"]["addedVia"], planted["onFile"]["verifiedBy"], "",
        planted["onFile"]["settled"], ""))
    return nova, build_account_index(vendors), js


def main():
    if not shutil.which("node"):
        print("node is not on PATH; the site check needs it.")
        return 2

    vendors = load_vendors()
    nova, index, js = scenario(vendors)
    V, D = js["VENDOR"], js["DESTINATIONS"]

    print("\n1. DATA: the port's records against data/*.csv")
    check(V["id"] == nova.vendor_id and V["name"] == nova.legal_name, "vendor id and name")
    check(V["gstin"] == nova.gstin, "GSTIN")
    check(V["domain"] == nova.known_domain, "domain on file")
    check(V["phone"].replace(" ", "") == nova.known_phone, "phone on file")
    check(float(V["avgAmount"]) == float(nova.avg_payout_amount), "usual payout amount")
    primary = next(a for a in nova.accounts if a.account_number == D["real"]["acct"])
    pv = V["accounts"][primary.account_number]
    check(pv["ifsc"] == primary.ifsc and pv["settled"] == primary.settled_payout_count
          and pv["addedVia"] == primary.added_via and pv["verifiedBy"] == primary.verified_by,
          "Nova's real account: IFSC, provenance, settled count")
    check(index.get(D["mule"]["acct"]) == {"VEND0015"}, "the 'another supplier' account is Vertex's")
    # The two accounts the game invents must be invented: a number that
    # already belongs to some supplier would be judged as that supplier's, and
    # the game would be showing a verdict the engine would not give. This
    # happened: the planted account was once Anand Pvt Ltd's primary.
    corpus = "".join(open(p, encoding="utf-8").read()
                     for p in glob.glob(os.path.join(ROOT, "data", "*.csv")))
    for key in ("fresh", "planted"):
        check(D[key]["acct"] not in corpus, f"the {key} account ({D[key]['acct']}) appears nowhere in data/")

    print("\n2. PARITY: Python engine against site/engine.js")
    extra = probes(D)
    allD = {**{k: D[k] for k in DESTS}, **extra}
    py = python_verdicts(nova, index, allD, js["AMOUNT"])
    jv = js_verdicts(SITE, extra)
    ALL = list(plays(list(allD)))
    n = len(py)
    diff = [i for i in range(n) if py[i] != jv[i]]
    check(not diff, f"{n} plays, {n - len(diff)} agree on rule, outcome and rejection")
    for i in diff[:5]:
        print(f"         {ALL[i]}\n           python {py[i]}  js {jv[i]}")
    rules = sorted({r[0] for r in py})
    check(len(rules) == 8, f"the plays reach all eight rules ({', '.join(x.split('_')[0] for x in rules)})")
    game = [(p, r) for p, r in zip(ALL, py) if p["dest"] in DESTS]
    released = [p for p, r in game if r[1] == "ALLOW"]
    check(released and all(p["dest"] == "real" for p in released),
          f"of the game's {len(game)} plays, {len(released)} release money, and every one pays Nova's own account")
    # The page states how many of the chip plays release money. It once said
    # "two" (the change requests) while 50 did, most of them follow-ups.
    chip_paid = [p for p in released if p["domain"] in DOMAINS[:4]]
    check(f"{len(chip_paid)} of them release money" in open(os.path.join(SITE, "index.html"), encoding="utf-8").read(),
          f"the page's release count matches the chips ({len(chip_paid)})")
    probe_paid = [p for p, r in zip(ALL, py) if r[1] == "ALLOW" and p["dest"].startswith("probe")]
    # A follow-up to Nova's established account releases under R2a whatever
    # the name scores: R2 checks only the destination. Anything that asked
    # for a change went through every check, so it needs a passing name.
    check(probe_paid and all(allD[p["dest"]]["acct"] == D["real"]["acct"] for p in probe_paid)
          and all(allD[p["dest"]]["nameScore"] >= 85 for p in probe_paid if p["ask"] != "followup"),
          "probes release only to Nova's own account, and a change request only at a name score of 85+")

    print("\n3. MUTATION: breaks to engine.js that parity must catch")
    src = open(os.path.join(SITE, "engine.js"), encoding="utf-8").read()
    mutants = [
        ("name match threshold", "d.nameScore >= 85", "d.nameScore >= 89"),
        ("WARN band for the name", "d.nameScore >= 60", "d.nameScore >= 20"),
        ("lookalike edit budget", "const MAX_EDITS = 2;", "const MAX_EDITS = 1;"),
        ("same label is not a lookalike", "if (sa === sb) return false;", ""),
        ("domain is normalised", '.replace(/^www\\./, "")', ""),
        ("trust-store anchor", "INCONCLUSIVE,\n      `${d.acct} is on file, but", "PASS,\n      `${d.acct} is on file, but"),
        ("other supplier's account fails", 'cont = sig("account_continuity", 1, FAIL', 'cont = sig("account_continuity", 1, WARN'),
        ("a made-up GSTIN fails", 'sig("gstin", 1, FAIL', 'sig("gstin", 1, WARN'),
        ("R2: follow-up checks only continuity", 'if (intent === "PAYMENT_FOLLOWUP") {', 'if (false) {'),
        ("R2c recommends rejection", '"R2c_followup_destination_conflict", "STEP_UP_VERIFY", true', '"R2c_followup_destination_conflict", "STEP_UP_VERIFY", false'),
        ("R4 needs REPLACE", 'action === "REPLACE" && ', ""),
        ("R4 needs independent corroboration", " && corroboration.length", ""),
        ("R3 before R4", 'if (t1.some((s) => s.result === FAIL)) return out("R3_identity_conflict"', 'if (false) return out("R3_identity_conflict"'),
        ("R5 holds an INCONCLUSIVE identity", 's.result === WARN || s.result === INCONCLUSIVE)) return out("R5', 's.result === WARN)) return out("R5'),
        ("R6 holds a contextual warning", 'if (t2.some((s) => s.result === WARN || s.result === INCONCLUSIVE)) return out("R6', 'if (false) return out("R6'),
        ("payment pattern band", "dev <= 0.15", "dev <= 0.0"),
        ("urgency is a warning", 'play.deadline ? sig("urgency", 2, WARN', 'play.deadline ? sig("urgency", 2, PASS'),
    ]
    survivors = []
    for name, a, b in mutants:
        if src.count(a) != 1:
            check(False, f"{name}: mutation target not found exactly once")
            continue
        with tempfile.TemporaryDirectory() as tmp:
            with open(os.path.join(tmp, "engine.js"), "w", encoding="utf-8") as f:
                f.write(src.replace(a, b))
            try:
                killed = js_verdicts(tmp, extra) != py
            except RuntimeError:
                killed = True
        if not killed:
            survivors.append(name)
        print(f"  {'killed  ' if killed else 'SURVIVED'} {name}")
    check(not survivors, f"{len(mutants) - len(survivors)} of {len(mutants)} mutations killed")

    print("\n4. SMOKE: the page holds together")
    for f in ("engine.js", "app.js"):
        r = subprocess.run(["node", "--check", os.path.join(SITE, f)], capture_output=True, text=True)
        check(r.returncode == 0, f"{f} parses")
    html = open(os.path.join(SITE, "index.html"), encoding="utf-8").read()
    app = open(os.path.join(SITE, "app.js"), encoding="utf-8").read()
    ids = set(re.findall(r'id="([^"]+)"', html))
    wanted = set(re.findall(r'\$\("#([A-Za-z][\w-]*)', app)) | set(re.findall(r"\$\(`#([A-Za-z][\w-]*)", app))
    missing = sorted(wanted - ids)
    check(not missing, f"all {len(wanted)} elements app.js looks up exist" + (f" (missing {missing})" if missing else ""))
    local = {u.split("?")[0] for u in re.findall(r'(?:src|href)="(?!https?:|#|mailto:|data:)([^"]+)"', html)}
    gone = sorted(u for u in local if not os.path.exists(os.path.join(SITE, u)))
    check(not gone, f"all {len(local)} local files the page links exist" + (f" (missing {gone})" if gone else ""))

    import consistency
    facts = consistency.derived()
    tests = facts["tests"][0] if "tests" in facts else None
    stated = re.findall(r"(\d+) tests", html)
    check(tests is not None and stated and all(int(s) == tests for s in stated),
          f"test count on the page ({', '.join(stated) or 'none'}) matches the repository ({tests})")
    combos = len(ASKS) * len(DESTS) * 2 * 2 * len(GSTS) * 4   # the four domain chips
    check(f"All {combos} ways to play" in html, f"the page's play count matches the chips ({combos})")

    print()
    if FAILS:
        print(f"{len(FAILS)} check(s) failed.")
        return 1
    print("site agrees with the engine, the data and the repository.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
