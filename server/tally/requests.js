// XML request envelopes for TallyPrime's HTTP (XML) interface.
//
// Two request styles are used:
//  * Report export   - TALLYREQUEST "Export Data" + REPORTNAME (built-in reports
//                      such as Bills Receivable / Bills Payable).
//  * TDL collections - TALLYREQUEST "Export", TYPE "Collection" with an inline
//                      TDL COLLECTION definition, so we fetch exactly the fields
//                      we need from Groups, Vouchers and Companies.
// Both always ask for XML via SVEXPORTFORMAT = $$SysName:XML.

/** Escapes text for XML; characters XML 1.0 does not allow at all are dropped. */
export const escapeXml = (s) =>
  String(s ?? '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/** YYYYMMDD, the date format Tally expects in static variables. */
export function tallyDateParam(d) {
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

function staticVariables({ company, vars = {} } = {}) {
  const lines = ['<SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>'];
  if (company) lines.push(`<SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>`);
  for (const [name, value] of Object.entries(vars)) {
    const type = /DATE$/.test(name) ? ' TYPE="Date"' : '';
    lines.push(`<${name}${type}>${escapeXml(value)}</${name}>`);
  }
  return `<STATICVARIABLES>${lines.join('')}</STATICVARIABLES>`;
}

/** Export a built-in Tally report. */
export function reportRequest(reportName, options = {}) {
  return (
    '<ENVELOPE>' +
    '<HEADER><TALLYREQUEST>Export Data</TALLYREQUEST></HEADER>' +
    '<BODY><EXPORTDATA><REQUESTDESC>' +
    `<REPORTNAME>${escapeXml(reportName)}</REPORTNAME>` +
    staticVariables(options) +
    '</REQUESTDESC></EXPORTDATA></BODY>' +
    '</ENVELOPE>'
  );
}

/** Export an inline TDL collection. */
export function collectionRequest(name, { type, fetch = [], compute = [], filters = [], formulae = {}, ...options }) {
  const system = Object.entries(formulae)
    .map(([fname, expr]) => `<SYSTEM TYPE="Formulae" NAME="${fname}">${escapeXml(expr)}</SYSTEM>`)
    .join('');
  return (
    '<ENVELOPE>' +
    '<HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>' +
    `<TYPE>Collection</TYPE><ID>${name}</ID></HEADER>` +
    '<BODY><DESC>' +
    staticVariables(options) +
    '<TDL><TDLMESSAGE>' +
    `<COLLECTION NAME="${name}" ISMODIFY="No">` +
    `<TYPE>${type}</TYPE>` +
    (fetch.length ? `<FETCH>${fetch.join(', ')}</FETCH>` : '') +
    compute.map((c) => `<COMPUTE>${escapeXml(c)}</COMPUTE>`).join('') +
    (filters.length ? `<FILTERS>${filters.join(', ')}</FILTERS>` : '') +
    '</COLLECTION>' +
    system +
    '</TDLMESSAGE></TDL>' +
    '</DESC></BODY>' +
    '</ENVELOPE>'
  );
}

/** Imports (writes) into TallyPrime. `messages` is the XML of the <VOUCHER> / <LEDGER> ... elements. */
export function importVouchersRequest(messages, { company } = {}) {
  return (
    '<ENVELOPE>' +
    '<HEADER><VERSION>1</VERSION><TALLYREQUEST>Import</TALLYREQUEST><TYPE>Data</TYPE><ID>Vouchers</ID></HEADER>' +
    '<BODY><DESC>' +
    (company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : '') +
    '</DESC><DATA><TALLYMESSAGE xmlns:UDF="TallyUDF">' +
    messages +
    '</TALLYMESSAGE></DATA></BODY>' +
    '</ENVELOPE>'
  );
}

export function importMastersRequest(messages, { company } = {}) {
  return (
    '<ENVELOPE>' +
    '<HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>' +
    '<BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>All Masters</REPORTNAME>' +
    (company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : '') +
    '</REQUESTDESC><REQUESTDATA><TALLYMESSAGE xmlns:UDF="TallyUDF">' +
    messages +
    '</TALLYMESSAGE></REQUESTDATA></IMPORTDATA></BODY>' +
    '</ENVELOPE>'
  );
}

/** A name inside a TDL formula string: it cannot hold a double quote. */
export const formulaText = (s) => String(s).replace(/"/g, '');

export const CASH_BANK_GROUPS = ['Cash-in-Hand', 'Bank Accounts', 'Bank OD A/c'];

export const requests = {
  billsReceivable: (opts) => reportRequest('Bills Receivable', opts),

  billsPayable: (opts) => reportRequest('Bills Payable', opts),

  cashBankGroups: (opts) =>
    collectionRequest('DashCashBankGroups', {
      ...opts,
      type: 'Group',
      fetch: ['Name', 'Parent', 'ClosingBalance'],
      filters: ['DashIsCashBank'],
      formulae: {
        DashIsCashBank: CASH_BANK_GROUPS.map((g) => `$Name = "${g}"`).join(' OR '),
      },
    }),

  // Each cash and bank account: the ledgers directly under the three groups above, with their balance (for the
  // Cash & Bank page). Same kind of filter as the groups, so it works wherever that does.
  cashBankLedgers: (opts) =>
    collectionRequest('DashCashBankLedgers', {
      ...opts,
      type: 'Ledger',
      fetch: ['Name', 'Parent', 'ClosingBalance'],
      filters: ['DashIsCashBankLedger'],
      formulae: {
        DashIsCashBankLedger: CASH_BANK_GROUPS.map((g) => `$Parent = "${formulaText(g)}"`).join(' OR '),
      },
    }),

  vouchers: ({ from, to, ...opts }) =>
    collectionRequest('DashVouchers', {
      ...opts,
      type: 'Voucher',
      // AllLedgerEntries brings bill allocations (invoice refs) and bank
      // allocations (payment mode) for receipts.
      fetch: ['Date', 'VoucherTypeName', 'VoucherNumber', 'Reference', 'PartyLedgerName', 'Amount', 'IsCancelled', 'IsOptional', 'AllLedgerEntries'],
      vars: { SVFROMDATE: tallyDateParam(from), SVTODATE: tallyDateParam(to) },
    }),

  // Customer and vendor ledgers: group (Parent) for filters, and vendor
  // advances (debit balances under Sundry Creditors).
  // Closing stock per item (for the inventory figures).
  stockItems: (opts) =>
    collectionRequest('DashStockItems', {
      ...opts,
      type: 'StockItem',
      fetch: ['Name', 'Parent', 'Category', 'BaseUnits', 'ClosingBalance', 'ClosingRate', 'ClosingValue'],
    }),

  // The stock lines (item, quantity, amount) of every voucher in the period, for the quantity and
  // value sold per item. Only these fields are fetched, so the answer stays small.
  salesLines: ({ from, to, ...opts }) =>
    collectionRequest('DashSalesLines', {
      ...opts,
      type: 'Voucher',
      fetch: [
        'Date', 'VoucherTypeName', 'VoucherNumber',
        'AllInventoryEntries.StockItemName', 'AllInventoryEntries.BilledQty', 'AllInventoryEntries.Rate', 'AllInventoryEntries.Amount',
      ],
      vars: { SVFROMDATE: tallyDateParam(from), SVTODATE: tallyDateParam(to) },
    }),

  partyLedgers: (opts) =>
    collectionRequest('DashPartyLedgers', {
      ...opts,
      type: 'Ledger',
      fetch: ['Name', 'Parent', 'ClosingBalance'],
      compute: ['DashPrimary : $_PrimaryGroup'],
      filters: ['DashIsParty'],
      formulae: { DashIsParty: '$$IsBelongsTo:$$GroupSundryDebtors OR $$IsBelongsTo:$$GroupSundryCreditors' },
    }),

  // One sales invoice with its stock lines, tax ledgers and buyer details,
  // fetched on demand when the invoice is opened.
  invoiceDetail: ({ number, date, ...opts }) =>
    collectionRequest('DashInvoiceDetail', {
      ...opts,
      type: 'Voucher',
      fetch: [
        'Date', 'VoucherTypeName', 'VoucherNumber', 'PartyLedgerName', 'Amount',
        'PartyGSTIN', 'StateName', 'PlaceOfSupply', 'BasicBuyerName', 'BasicBuyerAddress',
        'BasicDueDateOfPymt', 'BasicOrderRef', 'BasicShippedBy', 'BasicFinalDestination', 'Narration',
        'AllInventoryEntries', 'AllLedgerEntries',
      ],
      filters: ['DashIsThisInvoice'],
      formulae: { DashIsThisInvoice: `$VoucherNumber = "${String(number).replace(/"/g, '')}"` },
      vars: { SVFROMDATE: tallyDateParam(date), SVTODATE: tallyDateParam(date) },
    }),

  // Look-ups that run before something is written: does this master or voucher exist already?
  ledgerByName: (name, opts) =>
    collectionRequest('DashLedgerByName', {
      ...opts,
      type: 'Ledger',
      fetch: ['Name', 'Parent'],
      filters: ['DashIsName'],
      formulae: { DashIsName: `$Name = "${formulaText(name)}"` },
    }),

  ledgersUnder: (group, opts) =>
    collectionRequest('DashLedgersUnder', {
      ...opts,
      type: 'Ledger',
      fetch: ['Name', 'Parent'],
      filters: ['DashIsUnder'],
      formulae: { DashIsUnder: `$Parent = "${formulaText(group)}"` },
    }),

  // The contact details and credit period of one ledger (used to check what writing them did).
  ledgerContact: (name, opts) =>
    collectionRequest('DashLedgerContact', {
      ...opts,
      type: 'Ledger',
      fetch: ['Name', 'Parent', 'Email', 'EmailCC', 'LedgerMobile', 'LedgerPhone', 'BillCreditPeriod'],
      filters: ['DashIsName'],
      formulae: { DashIsName: `$Name = "${formulaText(name)}"` },
    }),

  // Every ledger name, for the suggestions in the entry forms.
  ledgerNames: (opts) => collectionRequest('DashLedgerNames', { ...opts, type: 'Ledger', fetch: ['Name', 'Parent'] }),

  // For the sales invoice screen: the account groups (to tell a sales or tax ledger from the rest),
  // the godowns, and the voucher types made under Sales.
  groups: (opts) => collectionRequest('DashGroups', { ...opts, type: 'Group', fetch: ['Name', 'Parent'] }),

  godownNames: (opts) => collectionRequest('DashGodowns', { ...opts, type: 'Godown', fetch: ['Name'] }),

  salesVoucherTypes: (opts) =>
    collectionRequest('DashSalesVoucherTypes', {
      ...opts,
      type: 'VoucherType',
      fetch: ['Name', 'Parent'],
      filters: ['DashIsSalesType'],
      formulae: { DashIsSalesType: '$Parent = "Sales"' },
    }),

  stockItemByName: (name, opts) =>
    collectionRequest('DashStockItemByName', {
      ...opts,
      type: 'StockItem',
      fetch: ['Name', 'Parent', 'BaseUnits'],
      filters: ['DashIsName'],
      formulae: { DashIsName: `$Name = "${formulaText(name)}"` },
    }),

  unitByName: (name, opts) =>
    collectionRequest('DashUnitByName', {
      ...opts,
      type: 'Unit',
      fetch: ['Name'],
      filters: ['DashIsName'],
      formulae: { DashIsName: `$Name = "${formulaText(name)}"` },
    }),

  stockGroupByName: (name, opts) =>
    collectionRequest('DashStockGroupByName', {
      ...opts,
      type: 'StockGroup',
      fetch: ['Name', 'Parent'],
      filters: ['DashIsName'],
      formulae: { DashIsName: `$Name = "${formulaText(name)}"` },
    }),

  voucherByNumber: ({ type, number, from, to, ...opts }) =>
    collectionRequest('DashVoucherByNumber', {
      ...opts,
      type: 'Voucher',
      fetch: ['Date', 'VoucherTypeName', 'VoucherNumber', 'Reference', 'MasterID', 'Amount', 'IsCancelled'],
      filters: ['DashIsThisVoucher'],
      // The reference keeps the dashboard's number when TallyPrime numbers the voucher itself.
      formulae: { DashIsThisVoucher: `($VoucherNumber = "${formulaText(number)}" OR $Reference = "${formulaText(number)}") AND $VoucherTypeName = "${formulaText(type)}"` },
      vars: { SVFROMDATE: tallyDateParam(from), SVTODATE: tallyDateParam(to) },
    }),

  // One voucher by TallyPrime's own id, to learn the number it was given.
  voucherByMasterId: ({ id, from, to, ...opts }) =>
    collectionRequest('DashVoucherByMasterId', {
      ...opts,
      type: 'Voucher',
      fetch: ['Date', 'VoucherTypeName', 'VoucherNumber', 'Reference', 'MasterID'],
      filters: ['DashIsThisId'],
      formulae: { DashIsThisId: `$MasterId = ${Number(id) || 0}` },
      vars: { SVFROMDATE: tallyDateParam(from), SVTODATE: tallyDateParam(to) },
    }),

  companies: (opts) =>
    collectionRequest('DashCompanies', {
      ...opts,
      type: 'Company',
      fetch: ['Name', 'BooksFrom', 'Address', 'StateName', 'PinCode', 'GSTRegistrationNumber'],
    }),
};
