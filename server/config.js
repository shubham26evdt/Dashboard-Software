import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const positive = (value, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

/**
 * How "Send WhatsApp" works.
 *   web   opens WhatsApp Web with the message ready (default). WhatsApp does not report
 *         delivery for these, so there are no ticks.
 *   cloud sends through the WhatsApp Business Cloud API, which reports sent / delivered /
 *         read back to /api/whatsapp/webhook. Used automatically once WHATSAPP_ACCESS_TOKEN
 *         and WHATSAPP_PHONE_NUMBER_ID are set.
 *   demo  same flow, against the built-in simulator (mock-whatsapp/). Nothing real is sent.
 */
function whatsappConfig() {
  const accessToken = (process.env.WHATSAPP_ACCESS_TOKEN || '').trim();
  const phoneNumberId = (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  const asked = (process.env.WHATSAPP_MODE || '').trim().toLowerCase();
  let mode = ['web', 'cloud', 'demo'].includes(asked) ? asked : accessToken && phoneNumberId ? 'cloud' : 'web';
  let problem = '';
  if (mode === 'cloud' && !(accessToken && phoneNumberId)) {
    problem = 'WHATSAPP_MODE=cloud needs WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID; using WhatsApp Web instead.';
    mode = 'web';
  }
  const demo = mode === 'demo';
  return {
    mode,
    problem,
    accessToken: demo ? accessToken || 'demo-token' : accessToken,
    phoneNumberId: demo ? phoneNumberId || 'demo-phone' : phoneNumberId,
    apiVersion: (process.env.WHATSAPP_API_VERSION || 'v21.0').trim(),
    apiBase: demo ? `http://localhost:${positive(process.env.MOCK_WHATSAPP_PORT, 9100)}` : 'https://graph.facebook.com',
    /** Meta calls GET /api/whatsapp/webhook with this once, when the webhook is registered. */
    verifyToken: (process.env.WHATSAPP_VERIFY_TOKEN || (demo ? 'demo-verify' : '')).trim(),
    /** Signs every webhook call (X-Hub-Signature-256). Unsigned or wrongly signed calls are rejected. */
    appSecret: (process.env.WHATSAPP_APP_SECRET || (demo ? 'demo-app-secret' : '')).trim(),
  };
}

/**
 * Demo data (on by default): a database that starts empty is filled with made-up follow-ups, a message
 * history, contacts, CRM stages and account managers, and that is refreshed every month. For a real
 * company set DEMO_DATA=off: it starts empty, nothing is invented and nothing is ever replaced.
 */
const demoData = (process.env.DEMO_DATA || 'on').trim().toLowerCase() !== 'off';
const managers = (process.env.ACCOUNT_MANAGERS || '').split(',').map((m) => m.trim()).filter(Boolean);

export const config = {
  demoData,
  /** The people a customer can be assigned to (ACCOUNT_MANAGERS="Asha, Ravi"). */
  accountManagers: managers.length ? managers : demoData ? ['Priya Nair', 'Rahul Verma', 'Anita Desai'] : ['Accounts Team'],
  whatsapp: whatsappConfig(),
  /** Automatic payment reminders (Advanced settings). AUTO_REMINDERS=off switches the sender off. */
  autoReminders: {
    enabled: (process.env.AUTO_REMINDERS || 'on').trim().toLowerCase() !== 'off',
    /** Reminders for a day go out once it is past this hour (0-23, server time). */
    hour: Math.min(23, Math.max(0, Math.floor(Number(process.env.AUTO_REMINDER_HOUR ?? 10)) || 0)),
    intervalMs: 10 * 60_000,
  },
  /** TallyPrime HTTP endpoint (F1 > Settings > Connectivity). */
  tallyUrl: (process.env.TALLY_URL || 'http://localhost:9000').replace(/\/+$/, ''),
  /** Optional: company to read, sent as SVCURRENTCOMPANY. Empty = Tally's active company. */
  tallyCompany: (process.env.TALLY_COMPANY || '').trim(),
  /** Where the app keeps its own small files (the Tally Connector's key). run-all.js sets DATA_DIR for the installed app. */
  dataDir: path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data')),
  /**
   * How the dashboard reaches TallyPrime.
   *   direct     (default) it calls TALLY_URL itself: TallyPrime is on this PC or on the same network.
   *   connector  the Tally Connector, a small program on the Tally PC, calls the dashboard and carries
   *              every request to TallyPrime and back (TALLY_VIA=connector). TALLY_URL is not used.
   * The connector proves who it is with a key: CONNECTOR_KEY, or one made on first start and saved in
   * <data>/connector-key.txt.
   */
  connector: {
    enabled: (process.env.TALLY_VIA || 'direct').trim().toLowerCase() === 'connector',
    key: (process.env.CONNECTOR_KEY || '').trim(),
  },
  /**
   * Writing to TallyPrime: entries made in the dashboard are imported into the company as vouchers and
   * masters. TALLY_WRITE=off keeps them in the dashboard only (read-only connection).
   * The ledgers below are the ones the simple entries post against; a missing one is created.
   */
  tallyWrite: {
    enabled: (process.env.TALLY_WRITE || 'on').trim().toLowerCase() !== 'off',
    salesLedger: (process.env.TALLY_SALES_LEDGER || 'Sales').trim(),
    purchaseLedger: (process.env.TALLY_PURCHASE_LEDGER || 'Purchase').trim(),
    salesReturnLedger: (process.env.TALLY_SALES_RETURN_LEDGER || 'Sales Returns').trim(),
    purchaseReturnLedger: (process.env.TALLY_PURCHASE_RETURN_LEDGER || 'Purchase Returns').trim(),
    cashLedger: (process.env.TALLY_CASH_LEDGER || 'Cash').trim(),
    /** Where receipts that are not cash are deposited. Empty = the first ledger under Bank Accounts. */
    bankLedger: (process.env.TALLY_BANK_LEDGER || '').trim(),
    godown: (process.env.TALLY_GODOWN || 'Main Location').trim(),
    /** Where bank statement lines with no ledger go, when a person chooses to post them anyway. */
    suspenseLedger: (process.env.TALLY_SUSPENSE_LEDGER || 'Suspense').trim(),
    /** The tax and rounding ledgers of an item invoice. Created in TallyPrime when missing. */
    cgstLedger: (process.env.TALLY_CGST_LEDGER || 'Output CGST').trim(),
    sgstLedger: (process.env.TALLY_SGST_LEDGER || 'Output SGST').trim(),
    igstLedger: (process.env.TALLY_IGST_LEDGER || 'Output IGST').trim(),
    roundOffLedger: (process.env.TALLY_ROUNDOFF_LEDGER || 'Round Off').trim(),
    /** Send the GST rate of a new stock item too (needs GST switched on in the company). */
    gstOnStockItems: (process.env.TALLY_POST_GST || 'off').trim().toLowerCase() === 'on',
  },
  syncIntervalMs: positive(process.env.SYNC_INTERVAL_MS, 60_000),
  tallyTimeoutMs: positive(process.env.TALLY_TIMEOUT_MS, 20_000),
  port: positive(process.env.PORT, 4000),
  /**
   * Which proxies to believe about who is calling (Express "trust proxy"). The default trusts only a program on this
   * PC (a Cloudflare tunnel, nginx), so the sign-in limit counts each visitor on its own instead of counting the
   * tunnel. Use "false" when the dashboard is reached directly, or a count/address for a proxy on another machine.
   */
  trustProxy: (() => {
    const v = (process.env.TRUST_PROXY || 'loopback').trim();
    return /^(true|false)$/i.test(v) ? v.toLowerCase() === 'true' : /^\d+$/.test(v) ? Number(v) : v;
  })(),
  /** Network address to listen on. Unset = all of them. A client's dashboard is only reachable from this PC. */
  listenHost: (process.env.LISTEN_HOST || '').trim() || undefined,
  /**
   * Sign-in. The administrator signs in to this dashboard and creates a login for each client, whose Tally PC
   * connects through the Tally Connector with that client's own key. AUTH=off removes the login (and with it the
   * client accounts).
   */
  auth: {
    enabled: (process.env.AUTH || 'on').trim().toLowerCase() !== 'off' && !process.env.HUB_SECRET,
    adminUsername: (process.env.ADMIN_USERNAME || 'admin').trim().toLowerCase(),
    /** When set, this is the administrator's password (also the way back in if it was forgotten). */
    adminPassword: process.env.ADMIN_PASSWORD || '',
    /**
     * A starting password for the administrator, given to them in advance. It is used only until they choose their own
     * at the first sign-in: unlike ADMIN_PASSWORD it is never applied again afterwards.
     */
    adminStartPassword: process.env.ADMIN_START_PASSWORD || '',
    /**
     * "Keep me signed in on this device": how many days a sign-in lasts without being used (each visit renews it).
     * 0 switches the option off, and every sign-in then ends when the browser is closed or after 12 hours.
     */
    rememberDays: (() => {
      const n = Number(process.env.REMEMBER_DAYS ?? 7);
      return Number.isFinite(n) ? Math.min(90, Math.max(0, n)) : 7;
    })(),
    /**
     * The super admin: whoever supplies the dashboard. There is one only when a password for it is given, either
     * plainly (applied at every start) or as the hash the installer puts in (applied when it changes).
     */
    superUsername: (process.env.SUPER_ADMIN_USERNAME || 'superadmin').trim().toLowerCase(),
    superPassword: process.env.SUPER_ADMIN_PASSWORD || '',
    superPasswordHash: (process.env.SUPER_ADMIN_PASSWORD_HASH || '').trim(),
  },
  clients: {
    /** Each client's own dashboard takes three ports from here up (web, database, one-copy lock). */
    portBase: positive(process.env.CLIENT_PORT_BASE, 4600),
  },
  /** Set only in a client's own dashboard: it answers only requests the main dashboard passes on with this. */
  hubSecret: process.env.HUB_SECRET || '',
  /**
   * Postgres for the app's own data. Unset = the built-in development database
   * that `npm run dev` starts (scripts/dev-db.js). Set it to use a real server.
   */
  databaseUrl: process.env.DATABASE_URL || 'postgres://postgres:postgres@127.0.0.1:54329/postgres',
  databasePoolSize: positive(process.env.DATABASE_POOL_SIZE, 5),

  /** Business rules used by the dashboard metrics. */
  rules: {
    overdueAlertDays: 45, // receivables older than this are flagged
    badDebtDays: 180, // parties with bills overdue longer than this are bad debtors
    upcomingWindowDays: 7, // "due soon" window for invoices and payments
    slowCollectionDays: 60, // weighted bill age above this raises an alert
    cashHealthyRatio: 0.25, // cash & bank >= 25% of payables is healthy
  },
};
