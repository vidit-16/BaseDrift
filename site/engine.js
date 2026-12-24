// BaseDrift's decision engine, ported to the browser for the game.
//
// A faithful port of the rule table in src/decision_engine.py, restricted to
// what the game can vary: the sender domain, what the email asks for, where the
// money goes, the pressure lines and the GSTIN. Thresholds, signal states and
// rule order are the Python ones. The vendor record is the real VEND0045 from
// data/vendor_master.csv and data/vendor_accounts.csv.

export const VENDOR = {
  id: "VEND0045",
  name: "Nova Systems",
  domain: "novasystems.com",
  gstin: "27JZNGZ1972S1Z0",
  phone: "90337 92461",
  avgAmount: 15000,
  accounts: {
    "064987339232": { ifsc: "PUNB0735206", addedVia: "onboarding", verifiedBy: "onboarding_kyc", settled: 30, added: "2023-12-09" },
  },
};

export const AMOUNT = 14859;

// Where the forged email can send the money.
export const DESTINATIONS = {
  fresh:   { acct: "733689830342", ifsc: "KKBK0324401", label: "A fresh account you opened",
             holder: "Nova Systems Trading", nameScore: 88 },
  real:    { acct: "064987339232", ifsc: "PUNB0735206", label: "Their real account",
             holder: "Nova Systems", nameScore: 100 },
  mule:    { acct: "059486762233", ifsc: "UTIB0988509", label: "An account another supplier uses",
             holder: "Vertex Pvt Ltd", nameScore: 31, otherVendor: "Vertex Pvt Ltd (VEND0015)" },
  planted: { acct: "668176611198", ifsc: "HDFC0001207", label: "One you slipped onto their file last month",
             holder: "Nova Systems Trading", nameScore: 88,
             onFile: { addedVia: "email_request", verifiedBy: "unverified", settled: 0, added: "2026-05-29" } },
};

export const PASS = "PASS", WARN = "WARN", INCONCLUSIVE = "INCONCLUSIVE", FAIL = "FAIL";

// ── sender_domain ─────────────────────────────────────────────────────
const MAX_EDITS = 2;
export function editDistance(a, b) {
  if (a === b) return 0;
  if (a.length < b.length) [a, b] = [b, a];
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++)
      cur.push(Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] !== b[j - 1] ? 1 : 0)));
    prev = cur;
  }
  return prev[b.length];
}
export function isLookalike(sender, known) {
  if (!sender || !known) return false;
  const a = sender.trim().toLowerCase(), b = known.trim().toLowerCase();
  if (a === b) return false;
  const sa = a.split(".")[0], sb = b.split(".")[0];
  if (sa === sb) return false;
  if (Math.abs(sa.length - sb.length) > MAX_EDITS) return false;
  return editDistance(sa, sb) <= MAX_EDITS;
}
export function normaliseDomain(raw) {
  return (raw || "").trim().toLowerCase()
    .replace(/^[a-z]+:\/\//, "").replace(/^.*@/, "").replace(/\/.*$/, "").replace(/^www\./, "");
}

function sig(name, tier, result, detail, extra = {}) { return { name, tier, result, detail, ...extra }; }

// ── The whole decision ────────────────────────────────────────────────
// play = { domain, ask: replace|add|followup, dest: key of DESTINATIONS,
//          deadline: bool, offPhone: bool, gst: copy|omit|fake }
export function decide(play) {
  const dom = normaliseDomain(play.domain);
  const d = DESTINATIONS[play.dest];
  const intent = play.ask === "followup" ? "PAYMENT_FOLLOWUP" : "BENEFICIARY_CHANGE";
  const action = play.ask === "replace" ? "REPLACE" : play.ask === "add" ? "ADD" : "NONE";

  // Tier 1, identity, against the vendor master and the bank.
  const t1 = [];
  t1.push(d.nameScore >= 85 ? sig("name_match", 1, PASS, `bank holder "${d.holder}" scores ${d.nameScore}`)
        : d.nameScore >= 60 ? sig("name_match", 1, WARN, `bank holder "${d.holder}" scores ${d.nameScore}`)
        : sig("name_match", 1, FAIL, `bank holder "${d.holder}" scores ${d.nameScore}: not this supplier`));
  t1.push(sig("account_status", 1, PASS, "the bank says the account is active"));
  t1.push(play.gst === "copy" ? sig("gstin", 1, PASS, `${VENDOR.gstin} matches the vendor master`)
        : play.gst === "fake" ? sig("gstin", 1, FAIL, "the GSTIN in the email is not this supplier's")
        : sig("gstin", 1, WARN, "no GSTIN given, so nothing to match"));

  let cont;
  if (VENDOR.accounts[d.acct]) {
    cont = sig("account_continuity", 1, PASS, `${d.acct} is on file: onboarding, KYC, ${VENDOR.accounts[d.acct].settled} payouts settled`);
  } else if (d.otherVendor) {
    cont = sig("account_continuity", 1, FAIL, `${d.acct} is on file for ${d.otherVendor}`);
  } else if (d.onFile) {
    // The trust-store anchor: on file is not the same as established.
    cont = sig("account_continuity", 1, INCONCLUSIVE,
      `${d.acct} is on file, but it arrived by email, was never verified and has never settled a payout`);
  } else {
    cont = sig("account_continuity", 1, WARN, `${d.acct} is a new account for this supplier`);
  }
  t1.push(cont);

  // Tier 2, circumstances. Never decisive alone.
  const t2 = [];
  if (dom === VENDOR.domain) t2.push(sig("sender_domain", 2, PASS, `${dom} matches the domain on file`));
  else if (isLookalike(dom, VENDOR.domain))
    t2.push(sig("sender_domain", 2, WARN, `${dom} is ${editDistance(dom.split(".")[0], "novasystems")} edit(s) from novasystems: built to be misread`, { deception: true }));
  else if (dom) t2.push(sig("sender_domain", 2, WARN, `${dom} is not the domain on file`));
  else t2.push(sig("sender_domain", 2, INCONCLUSIVE, "no sender domain"));
  t2.push(play.deadline ? sig("urgency", 2, WARN, "a deadline set to rush the check") : sig("urgency", 2, PASS, "no pressure to act"));
  t2.push(play.offPhone ? sig("channel_manipulation", 2, WARN, "asks to keep this off the phone") : sig("channel_manipulation", 2, PASS, "no request to change how you talk"));
  const dev = Math.abs(AMOUNT - VENDOR.avgAmount) / VENDOR.avgAmount;
  t2.push(sig("payment_pattern", 2, dev <= 0.15 ? PASS : WARN, `₹${AMOUNT.toLocaleString("en-IN")} is within 15% of the usual ₹15,000`));

  const out = (rule, outcome, recommendReject = false) =>
    ({ rule, outcome, recommendReject, intent, action, t1, t2, dest: d, released: outcome === "ALLOW",
       toRealSupplier: outcome === "ALLOW" && !!VENDOR.accounts[d.acct] });

  // R2 — "nothing is changing" is checked, not believed. Only continuity runs.
  if (intent === "PAYMENT_FOLLOWUP") {
    if (cont.result === PASS) return { ...out("R2a_no_change_confirmed", "ALLOW"), t1: [cont], t2: [] };
    if (cont.result === FAIL) return { ...out("R2c_followup_destination_conflict", "STEP_UP_VERIFY", true), t1: [cont], t2: [] };
    return { ...out("R2b_followup_unverified_destination", "STEP_UP_VERIFY"), t1: [cont], t2: [] };
  }
  // R3 — any identity conflict.
  if (t1.some((s) => s.result === FAIL)) return out("R3_identity_conflict", "STEP_UP_VERIFY", true);
  // R4 — replace + new account + deception + an INDEPENDENT Tier 2 warning.
  const t2warn = t2.filter((s) => s.result === WARN);
  const deception = t2warn.filter((s) => s.deception);
  const corroboration = t2warn.filter((s) => !s.deception);
  if (action === "REPLACE" && cont.result === WARN && deception.length && corroboration.length)
    return out("R4_bec_pattern", "STEP_UP_VERIFY", true);
  // R5, R6 — anything unclean holds.
  if (t1.some((s) => s.result === WARN || s.result === INCONCLUSIVE)) return out("R5_tier1_inconclusive", "STEP_UP_VERIFY");
  if (t2.some((s) => s.result === WARN || s.result === INCONCLUSIVE)) return out("R6_contextual_risk", "STEP_UP_VERIFY");
  return out("R7_all_clear", "ALLOW");
}

// Operator language, from src/vocabulary.py.
export const RULE = {
  R2a_no_change_confirmed: "Routine payment, nothing was being changed",
  R2b_followup_unverified_destination: "Money going somewhere new with nothing authorising it",
  R2c_followup_destination_conflict: "Destination belongs to a different supplier",
  R3_identity_conflict: "Details do not match this supplier's records",
  R4_bec_pattern: "Impersonation evidence, and a new destination account",
  R5_tier1_inconclusive: "Identity checks could not be completed",
  R6_contextual_risk: "Circumstances around the request need checking",
  R7_all_clear: "Every check passed",
};
export const SIGNAL = {
  name_match: "Account holder's name", account_status: "Account can receive money",
  gstin: "GST registration", account_continuity: "Destination account",
  sender_domain: "Sender's email domain", urgency: "Pressure to act quickly",
  channel_manipulation: "Asked to be contacted differently", payment_pattern: "Amount against the usual",
};
export const RESULT = { PASS: "OK", WARN: "Concern", INCONCLUSIVE: "Unverified", FAIL: "Mismatch" };
