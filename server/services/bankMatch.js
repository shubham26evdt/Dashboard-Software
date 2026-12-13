// Suggests the ledger a bank statement line belongs to.
//
// A suggestion is only ever a pre-filled answer that a person looks at before anything is posted. In order of how
// much it can be trusted:
//   rule      this payee was posted before: the ledger it went to then
//   invoice   the narration names an open invoice or bill (so the party is known, and what it settles)
//   name      the narration holds the words of a customer, supplier or other ledger
//   keyword   bank charges, interest, cash deposit / withdrawal
//   amount    the amount is exactly that of one open invoice or bill (the weakest guess)
//
// Nothing here talks to TallyPrime: it works on the lists it is given.

const BANK_WORDS = new Set(
  (
    'NEFT RTGS IMPS UPI ACH ECS NACH TRF TRANSFER TFR BY TO FROM CR DR CREDIT DEBIT CHQ CHEQUE CLG CLEARING DEP DEPOSIT WDL WITHDRAWAL ' +
    'PAYMENT PAYMENTS PMT PAID REF NO INR FUND FUNDS BANK BRANCH ONLINE MOB MOBILE BANKING INTERNET P2A P2P P2M THRU VIA INV INVOICE BILL ' +
    'SETTLEMENT VENDOR AC ACCOUNT SELF OKHDFC OKAXIS OKSBI OKICICI YBL PAYTM APL IBL AXL UPIQR MMT BIL INFT FT TPT DCARDFEE POS ECOM ' +
    'REMITTANCE ADVANCE ADV PART FINAL FOR THE AND MS'
  ).split(' '),
);
const NAME_STOP = new Set(['PVT', 'PRIVATE', 'LTD', 'LIMITED', 'CO', 'COMPANY', 'AND', 'THE', 'OF', 'MS', 'LLP', 'INC', 'CORP', 'CORPORATION', 'M']);
// Ledgers that are accounting heads rather than somebody a payment goes to or comes from.
const GENERIC_LEDGER = /^(sales|purchase|cash|bank|suspense|capital|profit|round|discount|opening|stock|input|output|cgst|sgst|igst|gst|tds|tcs|duties)\b/i;

/** The words of a text that identify who it is about (no bank jargon, no numbers, no filler). */
export function tokens(textValue, { names = false } = {}) {
  return String(textValue ?? '')
    .toUpperCase()
    .replace(/&/g, ' AND ')
    .split(/[^A-Z0-9]+/)
    .filter((t) => t.length >= 3 && !/\d/.test(t) && !BANK_WORDS.has(t) && !(names && NAME_STOP.has(t)));
}

/** What a narration says about the payee, as a key to remember: its first three identifying words. */
export function payeeKey(narration) {
  const t = tokens(narration, { names: true }).slice(0, 3);
  const key = t.join(' ');
  return key.length >= 6 && t.some((w) => w.length >= 4) ? key : '';
}

const alnum = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const sameAmount = (a, b) => Math.abs(a - b) < 0.005;

/** How well a ledger's words are found in the narration (0 to 1). */
function nameScore(ledgerTokens, narr) {
  let hit = 0;
  let strong = false;
  for (const t of ledgerTokens) {
    if (narr.set.has(t)) {
      hit += 1;
      if (t.length >= 4) strong = true;
    } else if (narr.list.some((n) => n.length >= 5 && t.startsWith(n))) {
      hit += 0.8; // a name cut short by the bank's field length
      strong = true;
    }
  }
  return strong ? hit / ledgerTokens.length : 0;
}

const KEYWORDS = [
  { debit: true, re: /bank charges?|sms charges?|service charges?|annual (maint|fee)|debit card|atm (chg|charges?)|min(imum)? bal|\bcharges\b|gst on|\bigst\b|\bcgst\b|\bsgst\b|\bfees?\b|folio/i, ledger: /bank charges?|bank fees?/i, why: 'Bank charges' },
  { credit: true, re: /interest (credit|paid|pd|cr)|credit interest|int\.? ?pd|\binterest\b|int\.? ?cr/i, ledger: /^interest (received|income|earned)|^interest$|bank interest/i, why: 'Interest' },
  { credit: true, re: /cash dep|cash deposit|by cash|\bcdm\b/i, cash: true, why: 'Cash deposit' },
  { debit: true, re: /cash w(dl|ithdrawal)|atm w(dl|ithdrawal)|\bnwd\b|\bself\b|cash paid/i, cash: true, why: 'Cash withdrawal' },
];

/**
 * ctx: {
 *   ledgers:     [{ name, kind }]   every ledger; kind is 'debtor', 'creditor' or 'other'
 *   receivables: [{ ref, party, amount }]   open customer bills
 *   payables:    [{ ref, party, amount }]   open supplier bills
 *   rules:       [{ key, ledger }]   what earlier lines taught
 *   cashLedger:  the name of the Cash ledger
 *   exclude:     the statement's own bank ledger (never a counter ledger)
 * }
 * Returns { ledger, confidence, reason, invoices } or null.
 */
export function suggest(line, ctx) {
  const money = line.credit > 0 ? line.credit : line.debit;
  const incoming = line.credit > 0;
  const text = `${line.narration} ${line.ref ?? ''}`;
  const narr = { list: tokens(text, { names: true }) };
  narr.set = new Set(narr.list);
  const known = new Set(ctx.ledgers.map((l) => l.name.toLowerCase()));
  const allowed = (name) => name && name.toLowerCase() !== (ctx.exclude ?? '').toLowerCase() && known.has(name.toLowerCase());
  const bills = (incoming ? ctx.receivables : ctx.payables) ?? [];

  // 1. what was learned from posted lines (the rule that names the most words wins)
  let rule = null;
  for (const r of ctx.rules ?? []) {
    const words = r.key.split(' ');
    if (words.every((w) => narr.set.has(w)) && allowed(r.ledger) && (!rule || words.length > rule.words)) rule = { ledger: r.ledger, words: words.length };
  }

  // 2. an invoice or bill that the narration names
  const text2 = alnum(text);
  const named = bills.filter((b) => alnum(b.ref).length >= 6 && text2.includes(alnum(b.ref)));
  if (named.length) {
    const party = named[0].party;
    const refs = named.filter((b) => b.party === party).map((b) => b.ref);
    if (allowed(party)) return { ledger: party, confidence: 'invoice', reason: `Mentions ${refs.join(', ')}`, invoices: refs };
  }

  // 3. the words of a ledger's name
  const direction = incoming ? 'debtor' : 'creditor';
  let best = null;
  let tie = false;
  for (const l of ctx.ledgers) {
    if (!allowed(l.name) || l.kind === 'bank' || GENERIC_LEDGER.test(l.name)) continue;
    const t = tokens(l.name, { names: true });
    if (!t.length || (t.length === 1 && t[0].length < 5)) continue;
    const score = nameScore(t, narr);
    if (score < 0.66) continue;
    const ranked = score + (l.kind === direction ? 0.05 : 0) + t.length * 0.001; // more words matched = more specific
    if (!best || ranked > best.ranked + 0.0001) {
      best = { ledger: l.name, ranked, t };
      tie = false;
    } else if (Math.abs(ranked - best.ranked) <= 0.0001 && l.name !== best.ledger) tie = true;
  }
  if (rule) {
    // A payee a person already posted beats any guess from the words.
    return { ledger: rule.ledger, confidence: 'rule', reason: 'Posted to this ledger before', invoices: matchAmount(bills, rule.ledger, money) };
  }
  if (best && !tie) {
    const invoices = matchAmount(bills, best.ledger, money);
    return {
      ledger: best.ledger,
      confidence: 'name',
      reason: invoices.length ? `Name matches; the amount is that of ${invoices[0]}` : 'The name is in the narration',
      invoices,
    };
  }

  // 4. keywords: charges, interest, cash
  for (const k of KEYWORDS) {
    if (((k.debit && !incoming) || (k.credit && incoming)) && k.re.test(line.narration)) {
      const target = k.cash ? ctx.ledgers.find((l) => l.name.toLowerCase() === (ctx.cashLedger ?? 'Cash').toLowerCase()) : ctx.ledgers.find((l) => k.ledger.test(l.name));
      if (target && allowed(target.name)) return { ledger: target.name, confidence: 'keyword', reason: k.why, invoices: [] };
    }
  }

  // 5. the amount of exactly one open bill
  const same = bills.filter((b) => sameAmount(b.amount, money));
  if (same.length === 1 && money >= 1000 && allowed(same[0].party)) {
    return { ledger: same[0].party, confidence: 'amount', reason: `The amount is exactly that of ${same[0].ref}`, invoices: [same[0].ref] };
  }
  return null;
}

/** The refs of the open bills of `ledger` whose amount is this line's amount (only when it is one bill). */
function matchAmount(bills, ledger, money) {
  const same = bills.filter((b) => b.party === ledger && sameAmount(b.amount, money));
  return same.length === 1 ? [same[0].ref] : [];
}

export function suggestAll(lines, ctx) {
  return new Map(lines.map((l) => [l.id, suggest(l, ctx)]));
}
