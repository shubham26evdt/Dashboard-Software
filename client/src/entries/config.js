// The Create Entries screens: for each kind, the fields its form asks for and what is saved.
//
// A field is stored on the entry itself when its key is one of TOP_KEYS (party, date, amount, number,
// narration); every other field goes into the entry's `details`.

export const TOP_KEYS = new Set(['party', 'date', 'amount', 'number', 'narration']);

export const STATUS_LABEL = {
  not_synced: 'Not synced',
  review: 'To review',
  approved: 'Approved',
  posted: 'Posted',
  error: 'Error',
};

export function isoToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function addDaysIso(iso, days) {
  const d = new Date(`${iso}T00:00:00`);
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const UNITS = ['Nos', 'Pcs', 'Kg', 'Gm', 'Mtr', 'Ltr', 'Box', 'Set', 'Pair', 'Dozen'];
const LEDGER_GROUPS = [
  'Sundry Debtors', 'Sundry Creditors', 'Bank Accounts', 'Cash-in-Hand', 'Sales Accounts', 'Purchase Accounts',
  'Direct Expenses', 'Indirect Expenses', 'Direct Incomes', 'Indirect Incomes', 'Duties & Taxes', 'Current Assets', 'Current Liabilities',
];

const text = (key, label, extra = {}) => ({ key, label, ...extra });
const half = { half: true };
const narration = (label = 'Narration (optional)') => text('narration', label, { type: 'textarea' });
const amount = (label = 'Amount (₹)', extra = {}) => text('amount', label, { type: 'amount', required: true, ...half, ...extra });
const date = (label, extra = {}) => text('date', label, { type: 'date', required: true, ...half, ...extra });

/**
 * label: what one entry is called. `derive` fills in the fields that follow from the others
 * (for example the movement of a contra entry) just before it is saved.
 */
export const ENTRY_KINDS = {
  invoice: {
    label: 'Invoice',
    fields: [
      text('party', 'Customer', { required: true, suggest: 'customers', placeholder: 'Start typing a customer name' }),
      date('Invoice date'),
      text('dueDate', 'Due date', { type: 'date', ...half }),
      amount(),
      text('number', 'Invoice no. (optional)', { ...half, placeholder: 'Leave empty and it is numbered for you' }),
      narration(),
    ],
    defaults: () => ({ dueDate: addDaysIso(isoToday(), 30) }),
    derive: (top, details, options) => {
      const match = options?.customers?.find((c) => c.name === top.party);
      if (match) details.group = match.group;
    },
  },

  'sales-order': {
    label: 'Sales Order',
    fields: [
      text('party', 'Customer', { required: true, suggest: 'customers', placeholder: 'Start typing a customer name' }),
      date('Order date'),
      text('deliveryDate', 'Expected delivery', { type: 'date', ...half }),
      text('item', 'Item', { required: true, suggest: 'stockItems', placeholder: 'A stock item in TallyPrime', ...half }),
      text('qty', 'Quantity', { type: 'number', required: true, ...half }),
      amount('Order value (₹)'),
      text('number', 'Order no. (optional)', half),
      narration(),
    ],
  },

  ledger: {
    label: 'Ledger',
    fields: [
      text('party', 'Ledger name', { required: true, placeholder: 'For example, Aarav Steel Traders' }),
      text('group', 'Under (group)', { type: 'select', options: LEDGER_GROUPS, required: true, ...half }),
      text('gstin', 'GSTIN (optional)', half),
      text('phone', 'Phone (optional)', half),
      text('openingBalance', 'Opening balance (₹)', { type: 'number', ...half }),
      text('openingType', 'Opening balance is', { type: 'select', options: ['Dr', 'Cr'], ...half }),
      text('date', 'Created on', { type: 'date', hidden: true }),
    ],
    defaults: () => ({ group: 'Sundry Debtors', openingType: 'Dr' }),
  },

  'purchase-bills': {
    label: 'Bill',
    reviewTitle: 'Review bill',
    fields: [
      text('party', 'Vendor', { required: true, suggest: 'suppliers', placeholder: 'Start typing a supplier name' }),
      text('gstin', 'Vendor GSTIN (optional)', half),
      text('number', 'Bill no. (optional)', half),
      date('Bill date'),
      text('dueDate', 'Due date', { type: 'date', ...half }),
      amount('Bill amount (₹)'),
      narration(),
    ],
    defaults: () => ({ dueDate: addDaysIso(isoToday(), 30) }),
  },

  // A bank statement file that has arrived (uploaded or forwarded). Only its name and what you add here is kept.
  'bank-statements': {
    label: 'Statement',
    reviewTitle: 'Review statement',
    keptHere: true, // the file itself is not read, so there is nothing to send to TallyPrime
    fields: [
      text('party', 'File name', { required: true, placeholder: 'For example, Acct_Statement_05112026.xlsx' }),
      text('bank', 'Bank ledger in Tally', { suggest: 'ledgers', placeholder: 'For example, HDFC Current A/c', ...half }),
      text('account', 'Account ending (optional)', { placeholder: 'Last four digits', ...half }),
      text('periodFrom', 'Statement from', { type: 'date', ...half }),
      text('periodTo', 'Statement to', { type: 'date', ...half }),
      text('date', 'Captured on', { type: 'date', hidden: true }),
      narration('Notes (optional)'),
    ],
  },

  'purchase-order': {
    label: 'Purchase Order',
    fields: [
      text('party', 'Vendor', { required: true, suggest: 'suppliers', placeholder: 'Start typing a supplier name' }),
      date('Order date'),
      text('deliveryDate', 'Expected delivery', { type: 'date', ...half }),
      text('item', 'Item', { required: true, suggest: 'stockItems', placeholder: 'A stock item in TallyPrime', ...half }),
      text('qty', 'Quantity', { type: 'number', required: true, ...half }),
      amount('Order value (₹)'),
      text('number', 'Order no. (optional)', half),
      narration(),
    ],
  },

  'debit-note': {
    label: 'Debit Note',
    fields: [
      text('party', 'Vendor', { required: true, suggest: 'suppliers', placeholder: 'Start typing a supplier name' }),
      date('Note date'),
      amount(),
      text('number', 'Note no. (optional)', half),
      text('against', 'Against bill no. (optional)', half),
      narration('Reason (optional)'),
    ],
  },

  'credit-note': {
    label: 'Credit Note',
    fields: [
      text('party', 'Customer', { required: true, suggest: 'customers', placeholder: 'Start typing a customer name' }),
      date('Note date'),
      amount(),
      text('number', 'Note no. (optional)', half),
      text('against', 'Against invoice no. (optional)', half),
      narration('Reason (optional)'),
    ],
  },

  'delivery-note': {
    label: 'Delivery Note',
    fields: [
      text('party', 'Customer', { required: true, suggest: 'customers', placeholder: 'Start typing a customer name' }),
      date('Delivery date'),
      text('item', 'Item', { required: true, suggest: 'stockItems', placeholder: 'A stock item in TallyPrime', ...half }),
      text('qty', 'Quantity', { type: 'number', required: true, ...half }),
      amount('Value of goods (₹)'),
      text('number', 'Delivery note no. (optional)', half),
      narration(),
    ],
  },

  'receipt-note': {
    label: 'Receipt Note',
    fields: [
      text('party', 'Supplier', { required: true, suggest: 'suppliers', placeholder: 'Start typing a supplier name' }),
      date('Received on'),
      text('item', 'Item', { required: true, suggest: 'stockItems', placeholder: 'A stock item in TallyPrime', ...half }),
      text('qty', 'Quantity', { type: 'number', required: true, ...half }),
      amount('Value of goods (₹)'),
      text('number', 'Receipt note no. (optional)', half),
      narration(),
    ],
  },

  'stock-item': {
    label: 'Stock Item',
    fields: [
      text('party', 'Item name', { required: true, placeholder: 'For example, Packing Tape 48mm' }),
      text('group', 'Group / category', { suggest: 'stockGroups', ...half, placeholder: 'For example, Packing Material' }),
      text('unit', 'Unit', { type: 'select', options: UNITS, required: true, ...half }),
      text('gst', 'GST rate (%)', { type: 'select', options: ['0', '5', '12', '18', '28'], ...half }),
      text('openingQty', 'Opening quantity', { type: 'number', ...half }),
      text('openingRate', 'Opening rate (₹)', { type: 'number', ...half }),
      text('date', 'Opening stock as on', { type: 'date', required: true, ...half }),
    ],
    defaults: () => ({ unit: 'Nos', gst: '18' }),
    // The value of the opening stock is quantity x rate.
    derive: (top, details) => {
      top.amount = Math.round((Number(details.openingQty) || 0) * (Number(details.openingRate) || 0) * 100) / 100;
    },
  },

  contra: {
    label: 'Contra Entry',
    fields: [
      text('from', 'Money goes from', { required: true, suggest: 'ledgers', placeholder: 'Cash or a bank ledger', ...half }),
      text('to', 'Money goes to', { required: true, suggest: 'ledgers', placeholder: 'Cash or a bank ledger', ...half }),
      text('instrument', 'Instrument', { type: 'select', options: ['Cash deposit', 'Cash withdrawal', 'Cheque', 'NEFT / RTGS', 'UPI', 'Other'], ...half }),
      amount(),
      date('Date'),
      text('number', 'Voucher no. (optional)', half),
      narration(),
    ],
    defaults: () => ({ instrument: 'Cash deposit' }),
    derive: (top, details) => {
      top.party = `${details.from} → ${details.to}`;
    },
  },

  'stock-journal': {
    label: 'Stock Journal',
    fields: [
      text('source', 'Source item (consumed)', { required: true, suggest: 'stockItems', ...half }),
      text('sourceQty', 'Quantity consumed', { type: 'number', ...half }),
      text('destination', 'Destination item (produced)', { required: true, suggest: 'stockItems', ...half }),
      text('destQty', 'Quantity produced', { type: 'number', ...half }),
      amount('Value (₹)'),
      date('Date'),
      text('number', 'Voucher no. (optional)', half),
      narration(),
    ],
    derive: (top, details) => {
      top.party = details.source;
    },
  },

  receipts: {
    label: 'Receipt',
    fields: [
      text('party', 'Customer', { required: true, suggest: 'customers', placeholder: 'Start typing a customer name' }),
      amount('Amount received (₹)'),
      date('Receipt date'),
      text('mode', 'Received by', { type: 'select', options: ['NEFT / RTGS', 'Cheque / DD', 'Cash', 'UPI', 'Others'], ...half }),
      text('bank', 'Received in (optional)', { suggest: 'ledgers', placeholder: 'Bank ledger; empty = the main bank account', ...half }),
      text('number', 'Voucher no. (optional)', half),
      text('invoices', 'Against invoices (optional)', { type: 'bills' }),
      narration(),
    ],
    defaults: () => ({ mode: 'NEFT / RTGS', invoices: [] }),
  },

  journals: {
    label: 'Journal',
    fields: [
      text('dr', 'Debit ledger', { required: true, suggest: 'ledgers', ...half }),
      text('cr', 'Credit ledger', { required: true, suggest: 'ledgers', ...half }),
      amount(),
      date('Date'),
      text('number', 'Voucher no. (optional)', half),
      narration(),
    ],
    derive: (top, details) => {
      top.party = details.dr;
    },
  },
};

/** The values a form starts with: the saved entry, or empty fields with today's date. */
export function initialValues(cfg, entry, preset = {}) {
  const values = {};
  const defaults = cfg.defaults?.() ?? {};
  for (const f of cfg.fields) {
    let v;
    if (entry) v = TOP_KEYS.has(f.key) ? entry[f.key] : entry.details?.[f.key];
    else v = preset[f.key] ?? defaults[f.key];
    if (f.type === 'bills') values[f.key] = Array.isArray(v) ? v : [];
    else if (f.key === 'date') values[f.key] = v || isoToday();
    else values[f.key] = v == null ? '' : String(v);
  }
  return values;
}

const filled = (v) => (Array.isArray(v) ? v.length > 0 : String(v ?? '').trim() !== '');

/** Which required fields are still empty. */
export const missingFields = (cfg, values) => cfg.fields.filter((f) => f.required && !filled(values[f.key])).map((f) => f.key);

/** The body to send to the server for these form values. */
export function buildPayload(cfg, values, options, channel) {
  const top = {};
  const details = {};
  for (const f of cfg.fields) {
    const raw = values[f.key];
    const target = TOP_KEYS.has(f.key) ? top : details;
    if (f.type === 'bills') target[f.key] = raw;
    else if (f.type === 'amount' || f.type === 'number') {
      if (String(raw).trim() !== '') target[f.key] = Number(raw);
      else if (target === top) target[f.key] = '';
    } else if (f.key === 'gst') target[f.key] = Number(raw) || 0;
    else target[f.key] = String(raw ?? '').trim();
  }
  cfg.derive?.(top, details, options);
  return { ...top, details, ...(channel ? { channel } : {}) };
}
