// The Cash & Bank page: every cash and bank account with its balance, from the latest Tally snapshot.
// (Its own file, with nothing that touches the database, so it can be tested on its own.)

const round2 = (n) => Math.round(n * 100) / 100;
const sum = (list, fn) => round2(list.reduce((s, x) => s + fn(x), 0));

/** The groups the Cash & Bank page lists, in the order it shows them. */
const CASH_BANK_GROUPS = ['Bank Accounts', 'Cash-in-Hand', 'Bank OD A/c'];
const sameName = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
/** Tally signs money held as a debit (negative): flipped, money in the bank is positive and an overdraft negative. */
const held = (closing) => round2(-closing) + 0; // "+ 0" turns -0 into 0

/**
 * Cash & bank by account, for the Cash & Bank page. The groups add up to the same total as the dashboard tile.
 * `other` is whatever a group holds that is not one of its listed accounts (an account in a sub-group), so the
 * page never disagrees with the tile. When this TallyPrime would not list the accounts (`detail` is false), only
 * the group totals are shown.
 */
export function buildCashBank(snapshot) {
  const cash = snapshot.cashBank ?? { groups: [], total: 0 };
  const accounts = snapshot.cashBankLedgers ?? null;
  const groups = CASH_BANK_GROUPS.map((name) => {
    const group = cash.groups.find((g) => sameName(g.name, name));
    const listed = (accounts ?? [])
      .filter((a) => sameName(a.group, name))
      .map((a) => ({ name: a.name, balance: held(a.closing) }))
      .sort((a, b) => b.balance - a.balance || a.name.localeCompare(b.name));
    const balance = group ? held(group.closing) : sum(listed, (a) => a.balance);
    const rest = round2(balance - sum(listed, (a) => a.balance));
    return { name, balance, accounts: listed, other: accounts && Math.abs(rest) >= 0.5 ? rest : 0 };
  }).filter((g) => g.balance !== 0 || g.accounts.length);
  return { company: snapshot.company, fetchedAt: snapshot.fetchedAt, total: cash.total, detail: accounts !== null, groups };
}
