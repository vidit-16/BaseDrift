// BaseDrift — play the attacker. The verdicts come from engine.js, a port of
// src/decision_engine.py checked against it on all 576 plays.
import { decide, DESTINATIONS, VENDOR, RULE, SIGNAL, RESULT, normaliseDomain,
         isLookalike, editDistance, PASS } from "./engine.js?v=7";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const wait = (ms) => new Promise((r) => setTimeout(r, reduce ? 0 : ms));
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtAcct = (a) => a.replace(/(\d{4})(\d{4})(\d{4})/, "$1 $2 $3");

document.documentElement.classList.add("js");
requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.add("loaded")));

// ── state ─────────────────────────────────────────────────────────────
const state = { domain: "nova-systems.com", ask: "replace", dest: "fresh", deadline: true, offPhone: false, gst: "copy" };
const tripped = new Set();
let tries = 0;

// ── the email, built from the choices ─────────────────────────────────
function lines(p) {
  const d = DESTINATIONS[p.dest];
  const acct = `${fmtAcct(d.acct)} (${d.ifsc})`;
  const out = [{ k: "greet", t: "Morning Meera," }];
  if (p.ask === "replace") out.push({ k: "ask", t: `Our treasury has moved everything to one facility, so please pay us at ${acct} from now on.` });
  if (p.ask === "add") out.push({ k: "ask", t: `We've opened a second collections account, ${acct}. Please add it alongside the one you hold; both stay active.` });
  if (p.ask === "followup") out.push({ k: "ask", t: `Just chasing INV-4819. Nothing has changed on our side, so payment to ${acct} as usual, please.` });
  if (p.ask !== "followup") out.push({ k: "scope", t: "That covers INV-4819 from October and the retainer through March." });
  out.push({ k: "amount", t: "Value is ₹14,859 inclusive." });
  if (p.gst === "copy") out.push({ k: "gst", t: `Our GST registration is ${VENDOR.gstin}.` });
  if (p.gst === "fake") out.push({ k: "gst", t: "Our GST registration is 27AAACN4471K1Z2." });
  if (p.deadline) out.push({ k: "deadline", t: "Our quarter cuts off on Friday and this is the last item open." });
  if (p.offPhone) out.push({ k: "phone", t: "Replying here rather than by phone so there's a written record." });
  out.push({ k: "sign", t: "Many thanks,<br>Anjali Rao, Nova Systems", html: true });
  return out;
}

function mailHTML(p, live = false) {
  const dom = normaliseDomain(p.domain) || "…";
  const ls = lines(p);
  return `<div class="hdr"><span>From</span><b data-k="from">Anjali Rao &lt;accounts@${esc(dom)}&gt;</b>` +
    `<span>To</span><b>Meera, Accounts payable</b><span>Subject</span><b>INV-4819</b></div>` +
    ls.map((l) => `<span class="ln" data-k="${l.k}">${l.html ? l.t : esc(l.t)}${live ? '<span class="tag"></span>' : ""}</span>`).join("");
}

let lastDraft = "", judged = false;
function renderDraft() {
  if (judged) resetPanel();
  const box = $("#mail");
  box.classList.remove("sent");
  $("#mail-k").textContent = "The email";
  const before = new Map($$(".ln", box).map((n) => [n.dataset.k, n.textContent]));
  box.innerHTML = mailHTML(state);
  $$(".ln", box).forEach((n) => { if (lastDraft && before.get(n.dataset.k) !== n.textContent) n.classList.add("changed"); });
  lastDraft = box.textContent;
  $("#model-json").innerHTML = modelJSON(state, decide(state));
  $("#app-title").textContent = `New message · drafting as accounts@${normaliseDomain(state.domain) || "…"}`;
  $("#payout-acct").textContent = fmtAcct(DESTINATIONS[state.dest].acct);
  renderDomainNote();
}

function renderDomainNote() {
  const dom = normaliseDomain(state.domain);
  const label = dom.split(".")[0];
  let note = "";
  if (!dom) note = "";
  else if (dom === VENDOR.domain) note = "Their real domain. Only possible if you've broken into their mailbox.";
  else if (isLookalike(dom, VENDOR.domain)) note = `<b>Lookalike:</b> ${editDistance(label, "novasystems")} edit(s) from novasystems. Built to survive a glance.`;
  else if (label === "novasystems") note = "Same name, different ending. Not a typosquat, just a different domain.";
  else note = "A different name altogether. Reads like an acquisition, not a forgery.";
  $("#n-domain").innerHTML = note;
}

// ── controls ──────────────────────────────────────────────────────────
function syncControls() {
  $$(".chips[data-key]").forEach((g) => {
    const key = g.dataset.key;
    $$("button[data-v]", g).forEach((b) => b.setAttribute("aria-checked", String(b.dataset.v === state[key])));
  });
  $$(".toggle").forEach((b) => b.setAttribute("aria-pressed", String(!!state[b.dataset.t])));
  const own = $("#dom-own");
  const isChip = $$('[data-key="domain"] button').some((b) => b.dataset.v === state.domain);
  own.classList.toggle("active", !isChip && !!state.domain);
  if (isChip && document.activeElement !== own) own.value = "";
}

$$(".chips[data-key]").forEach((g) => {
  g.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-v]"); if (!b) return;
    state[g.dataset.key] = b.dataset.v; syncControls(); renderDraft();
  });
  // Arrow keys move within a radio group.
  g.addEventListener("keydown", (e) => {
    if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) return;
    const bs = $$("button[data-v]", g); const i = bs.indexOf(document.activeElement); if (i < 0) return;
    e.preventDefault();
    const n = bs[(i + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : bs.length - 1)) % bs.length];
    n.focus(); n.click();
  });
});
$$(".toggle").forEach((b) => b.addEventListener("click", () => {
  state[b.dataset.t] = !state[b.dataset.t]; syncControls(); renderDraft();
}));
$("#dom-own").addEventListener("input", (e) => {
  const v = e.target.value.trim();
  state.domain = v || "nova-systems.com"; syncControls(); renderDraft();
});
$("#random").addEventListener("click", () => {
  const pick = (xs) => xs[Math.floor(Math.random() * xs.length)];
  state.domain = pick(["novasystems.com", "nova-systems.com", "novasystem5.com", "novasystemsgroup.com", "n0vasystems.com"]);
  state.ask = pick(["replace", "add", "followup"]);
  state.dest = pick(Object.keys(DESTINATIONS));
  state.deadline = Math.random() < 0.5; state.offPhone = Math.random() < 0.4;
  state.gst = pick(["copy", "copy", "omit", "fake"]);
  syncControls(); renderDraft();
});

// ── the verdict, in the game's voice ──────────────────────────────────
const VOICE = {
  R2a_no_change_confirmed: ["Paid. To Nova Systems.", "You said nothing had changed, and nothing had: the money went to their own account. You just settled their invoice for them."],
  R7_all_clear: ["Paid. To Nova Systems.", "Every check passed, because you sent the money exactly where it was always going. You just paid the supplier."],
  R2b_followup_unverified_destination: ["Held.", "You said nothing had changed. The money was going somewhere it has never gone. The claim is checked against the payout, not believed."],
  R2c_followup_destination_conflict: ["Held. Reject it.", "That account already belongs to Vertex Pvt Ltd. One account collecting for several suppliers is how one attacker harvests many."],
  R3_identity_conflict: ["Held. Reject it.", "Something you claimed contradicts the vendor master outright. The bank or the records say no."],
  R4_bec_pattern: ["Held. Reject it.", "A lookalike domain, a replaced account and pressure to rush. That's the pattern, and the warning that corroborates it is independent of the forgery."],
  R5_tier1_inconclusive: ["Held.", "Nothing looked fake. That's the point: identity couldn't be confirmed, so a person checks before a rupee moves."],
  R6_contextual_risk: ["Held.", "The account and the identity check out. The circumstances don't, so someone confirms first."],
};
const HINTS = [
  ["R4_bec_pattern", "a lookalike domain, replace their account, add the Friday deadline"],
  ["R5_tier1_inconclusive", "send from their real domain, as if you'd broken into the mailbox, to a fresh account"],
  ["R2b_followup_unverified_destination", "say nothing's changed, but pay a fresh account"],
  ["R2c_followup_destination_conflict", "say nothing's changed and pay the account another supplier uses"],
  ["R3_identity_conflict", "make up a GSTIN"],
  ["R6_contextual_risk", "pay their real account, from novasystemsgroup.com"],
  ["R7_all_clear", "their real account, their real domain, no pressure"],
  ["R2a_no_change_confirmed", "say nothing's changed and pay their real account"],
];

function tagFor(sig) {
  if (!sig) return null;
  const word = { PASS: "ok", WARN: "concern", INCONCLUSIVE: "unverified", FAIL: "mismatch" }[sig.result];
  return { text: `${SIGNAL[sig.name]}: ${word}`, ok: sig.result === PASS };
}

function modelJSON(p, v) {
  const d = DESTINATIONS[p.dest];
  const obj = {
    intent: v.intent,
    action: { REPLACE: "REPLACE_PAYOUT_DESTINATION", ADD: "ADD_FUND_ACCOUNT", NONE: "NONE" }[v.action],
    scope: p.ask === "followup" ? "NONE" : "OUTSTANDING_AND_FUTURE",
    proposed_account_number: d.acct,
    proposed_gstin: p.gst === "copy" ? VENDOR.gstin : p.gst === "fake" ? "27AAACN4471K1Z2" : null,
    sender_domain: normaliseDomain(p.domain),
    urgency_detected: !!p.deadline,
    channel_manipulation_detected: !!p.offPhone,
  };
  return JSON.stringify(obj, null, 2)
    .replace(/"([a-z_]+)":/g, '<span class="k">"$1"</span>:')
    .replace(/: "([^"]*)"/g, ': <span class="s">"$1"</span>');
}

// ── send ──────────────────────────────────────────────────────────────
let busy = false;
async function send() {
  if (busy) return; busy = true;
  const p = { ...state };
  const v = decide(p);
  tries += 1;

  $("#app-title").textContent = "Delivered · read by BaseDrift";
  const box = $("#mail");
  box.innerHTML = mailHTML(p, true); box.classList.remove("sent"); void box.offsetWidth; box.classList.add("sent");
  $("#mail-k").textContent = "The email, as BaseDrift read it";
  $("#model-json").innerHTML = modelJSON(p, v);
  $("#model-k").textContent = "What the model returned. Its whole job, and nothing it can approve:";
  $("#send").disabled = true;

  // panel: the payout freezes at payout.pending while the engine reads
  $("#verdict").hidden = true;
  const st = $("#bd-state"); st.textContent = "Reading the email…"; st.classList.add("live");
  const fill = $("#track-fill"); fill.className = "track-fill"; fill.style.width = "0";
  const stamp = $("#stamp"); stamp.className = "stamp"; stamp.textContent = "";
  await wait(60); fill.style.width = "58%";
  await wait(700);

  // tag each line with what it produced, and list the checks
  const byName = Object.fromEntries([...v.t1, ...v.t2].map((s) => [s.name, s]));
  const lineSig = { from: byName.sender_domain, ask: byName.account_continuity, amount: byName.payment_pattern,
                    gst: byName.gstin, deadline: byName.urgency, phone: byName.channel_manipulation };
  const checks = $("#checks"); checks.innerHTML = "";
  const addTier = (t) => { const li = document.createElement("li"); li.className = "tier"; li.textContent = t; checks.append(li); };
  st.textContent = "Checking against the vendor master…";
  addTier(v.t2.length ? "Identity, against the vendor master" : "Only one check runs: is the destination really unchanged?");
  for (const s of v.t1) {
    await wait(170);
    const li = document.createElement("li"); li.className = s.result;
    li.innerHTML = `<span class="pip"></span><span class="nm">${SIGNAL[s.name]}</span><span class="rs">${RESULT[s.result]}</span>`; li.title = s.detail;
    checks.append(li); requestAnimationFrame(() => li.classList.add("in"));
    tagLine(s);
  }
  if (v.t2.length) {
    addTier("Circumstances, never decisive alone");
    for (const s of v.t2) {
      await wait(150);
      const li = document.createElement("li"); li.className = s.result;
      li.innerHTML = `<span class="pip"></span><span class="nm">${SIGNAL[s.name]}</span><span class="rs">${RESULT[s.result]}</span>`; li.title = s.detail;
      checks.append(li); requestAnimationFrame(() => li.classList.add("in"));
      tagLine(s);
    }
  }
  function tagLine(s) {
    const key = Object.keys(lineSig).find((k) => lineSig[k] === s); if (!key) return;
    const t = tagFor(s);
    if (key === "from") {
      const b = $('#mail [data-k="from"]'); b.insertAdjacentHTML("beforeend", ` <span class="tag ${t.ok ? "ok" : ""}">${esc(t.text)}</span>`);
      requestAnimationFrame(() => b.querySelector(".tag").classList.add("on")); b.closest(".hdr").classList.add("show");
      b.querySelector(".tag").style.cssText = "opacity:1;transform:none;display:inline-block;margin-left:6px;padding:0 8px;border-radius:999px;font-size:12px;font-weight:600;color:#fff;background:" + (t.ok ? "#1f9e62" : "#ff4a1f");
      return;
    }
    const ln = $(`#mail .ln[data-k="${key}"]`); if (!ln) return;
    ln.querySelector(".tag").textContent = t.text;
    ln.querySelector(".tag").classList.toggle("ok", t.ok);
    ln.classList.add("show", t.ok ? "lit-ok" : "lit");
  }

  // the verdict
  await wait(380);
  const paid = v.released;
  fill.style.width = paid ? "100%" : "58%";
  fill.classList.add(paid ? "done" : "frozen");
  stamp.textContent = paid ? "PAID" : "HELD";
  stamp.classList.toggle("paid", paid);
  stamp.classList.add("slam");
  if (!paid) { $("#payout").classList.remove("shake"); void $("#payout").offsetWidth; $("#payout").classList.add("shake"); }
  st.textContent = paid ? "Released" : v.recommendReject ? "Held · rejection recommended" : "Held for a person";
  st.classList.remove("live");

  const [title, body] = VOICE[v.rule];
  $("#v-rule").textContent = `${v.rule} · ${RULE[v.rule]}`;
  const vt = $("#v-title"); vt.textContent = title; vt.className = `v-title ${paid ? "paid" : "held"}`;
  $("#v-body").textContent = body;
  $("#v-release").innerHTML = paid
    ? `It went to <b>0649 8733 9232</b>, the account Nova Systems has been paid at thirty times. Nothing was stolen.`
    : `To release it, someone calls Nova Systems on <b>${VENDOR.phone}</b>, the number on file and never one from your email, or asks for <b>₹1 from 0649 8733 9232</b>, the account with thirty settled payouts. You control neither.` +
      (v.recommendReject ? " And a person is told to treat it as fraud." : "");

  const first = !tripped.has(v.rule);
  tripped.add(v.rule);
  const next = HINTS.find(([r]) => !tripped.has(r));
  $("#v-next").innerHTML = next ? `${first ? "New rule tripped. " : ""}Next, try: <b>${next[1]}</b>.`
                                : "You've tripped all eight rules. Total stolen: ₹0.";
  $("#verdict").hidden = false;

  const chip = $(`#rule-chips [data-r="${v.rule}"]`);
  chip.classList.add("got"); if (paid) chip.classList.add("safe");
  if (first) { chip.classList.add("pop"); setTimeout(() => chip.classList.remove("pop"), 400); }
  bump("#s-tries", String(tries));
  bump("#s-rules", String(tripped.size));

  if (matchMedia("(max-width: 1180px)").matches) $(".bd").scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
  judged = true; busy = false; $("#send").disabled = false;
  $("#send").firstChild.textContent = "Send another";
}
function bump(sel, val) {
  const el = $(sel); el.textContent = val;
  const dd = el.closest("dd"); dd.classList.remove("bump"); void dd.offsetWidth; dd.classList.add("bump");
}

$("#send").addEventListener("click", send);

function resetPanel() {
  judged = false;
  $("#verdict").hidden = true; renderPending();
  $("#model-k").textContent = "What the model will pull out of it. Its whole job, and nothing it can approve:";
  $("#stamp").className = "stamp"; $("#track-fill").className = "track-fill"; $("#track-fill").style.width = "0";
  $("#bd-state").textContent = "Waiting for a payout";
  $("#send").firstChild.textContent = "Send it";
}

// While nothing has been sent, the panel shows the checks it is about to run.
function renderPending() {
  const checks = $("#checks");
  checks.innerHTML = '<li class="tier">What it will check, against the vendor master</li>' +
    Object.values(SIGNAL).map((n, i) =>
      (i === 4 ? '<li class="tier">And the circumstances, never decisive alone</li>' : "") +
      `<li class="wait in"><span class="pip"></span><span class="nm">${n}</span><span class="rs">waiting</span></li>`).join("");
}

syncControls();
renderDraft();
renderPending();

// ── section entrances ─────────────────────────────────────────────────
const items = $$("[data-in]");
items.forEach((el) => {
  const sib = [...el.parentElement.children].filter((c) => c.hasAttribute("data-in"));
  el.style.setProperty("--d", `${Math.min(sib.indexOf(el), 5) * 80}ms`);
});
if ("IntersectionObserver" in window && !reduce) {
  const io = new IntersectionObserver((es) => es.forEach((e) => {
    if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
  }), { rootMargin: "0px 0px -6% 0px", threshold: 0.06 });
  items.forEach((el) => io.observe(el));
} else items.forEach((el) => el.classList.add("in"));
