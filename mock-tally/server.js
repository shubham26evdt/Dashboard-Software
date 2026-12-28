// Mock TallyPrime HTTP server.
//
// Speaks TallyPrime's XML-over-HTTP protocol closely enough that the connector
// in server/ works unchanged against a real TallyPrime instance:
//   GET  /                     -> <RESPONSE>TallyPrime Server is Running</RESPONSE>
//   POST /  (Export Data)      -> Bills Receivable / Bills Payable reports
//   POST /  (Export Collection)-> inline TDL collections of Group, Ledger, Voucher, Company, StockItem, Unit, StockGroup
//   POST /  (Import Data)      -> vouchers and masters (see imports.js): checked like TallyPrime does, kept in
//                                 data/mock-tally-state.json and applied to the books, so the next sync reads them back
// Demo-only helpers (not part of Tally):
//   POST /__mock/receipt {"amount": 250000}  settle the oldest bills, money to Bank
//   POST /__mock/invoice {"party","amount","daysAgo","creditDays"}  book a new sales invoice
//   POST /__mock/reset                       restore the original books
//   GET  /__mock/state                       totals, for debugging

import http from 'node:http';
import { applyState, handleImport, importedCounts, importedState, loadState, resetState } from './imports.js';
import {
  COMPANY_INFO,
  COMPANY_NAME,
  allLedgers,
  applyInvoice,
  applyReceipt,
  customerProfile,
  invoiceLines,
  buildBooks,
  daysBetween,
  groupBalances,
  ledgerBalances,
  partyLedgers,
  startOfDay,
  stockSummary,
  summary,
  tallyDate,
  ymd,
} from './data.js';

const PORT = Number(process.env.MOCK_TALLY_PORT) || 9000;

loadState();

/** Fresh demo books with everything that was imported into TallyPrime applied on top. */
function freshBooks() {
  const fresh = buildBooks();
  applyState(fresh);
  return fresh;
}

let books = freshBooks();

// The demo books are anchored to "today"; rebuild them when the date changes.
function currentBooks() {
  if (books.builtFor !== ymd(startOfDay())) books = freshBooks();
  return books;
}

/** The value of a TDL filter such as `$Name = "x"` in the request, or undefined. */
function filterValue(request, field) {
  return unesc(request).match(new RegExp(`\\$${field}\\s*=\\s*"([^"]*)"`, 'i'))?.[1];
}

// ------------------------------------------------------------- XML helpers

const esc = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const unesc = (s) =>
  s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const amt = (n) => n.toFixed(2);

function tag(xml, name) {
  const m = xml.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? unesc(m[1].trim()) : null;
}

function envelope(body) {
  return `<ENVELOPE>\r\n${body}</ENVELOPE>\r\n`;
}

function collectionEnvelope(items) {
  return envelope(
    ' <HEADER>\r\n  <VERSION>1</VERSION>\r\n  <STATUS>1</STATUS>\r\n </HEADER>\r\n' +
      ' <BODY>\r\n  <DESC></DESC>\r\n  <DATA>\r\n   <COLLECTION>\r\n' +
      items.join('') +
      '   </COLLECTION>\r\n  </DATA>\r\n </BODY>\r\n',
  );
}

function lineError(message) {
  return envelope(` <LINEERROR>${esc(message)}</LINEERROR>\r\n`);
}

// ---------------------------------------------------------------- reports

/**
 * Bills Receivable / Bills Payable, in Tally's report-export shape: flat
 * repeated sibling groups (BILLFIXED, BILLCL, BILLDUE, BILLOVERDUE) per bill.
 * Receivables are debit balances (negative), payables credit (positive).
 */
function billsReport(bills, kind) {
  const today = startOfDay();
  const sign = kind === 'receivable' ? -1 : 1;
  const rows = [...bills]
    .sort((a, b) => a.dueDate - b.dueDate)
    .map(
      (b) =>
        ' <BILLFIXED>\r\n' +
        `  <BILLDATE>${tallyDate(b.date)}</BILLDATE>\r\n` +
        `  <BILLREF>${esc(b.ref)}</BILLREF>\r\n` +
        `  <BILLPARTY>${esc(b.party)}</BILLPARTY>\r\n` +
        ' </BILLFIXED>\r\n' +
        ` <BILLCL>${amt(sign * b.amount)}</BILLCL>\r\n` +
        ` <BILLDUE>${tallyDate(b.dueDate)}</BILLDUE>\r\n` +
        ` <BILLOVERDUE>${daysBetween(b.dueDate, today)}</BILLOVERDUE>\r\n`,
    );
  return envelope(rows.join(''));
}

// ------------------------------------------------------------ collections

function groupCollection(request, b) {
  // Honour the TDL filter formula by picking up every `$Name = "..."` in it.
  const wanted = [...unesc(request).matchAll(/\$Name\s*=\s*"([^"]+)"/gi)].map((m) => m[1].toLowerCase());
  const groups = groupBalances(b).filter((g) => !wanted.length || wanted.includes(g.name.toLowerCase()));
  return collectionEnvelope(
    groups.map(
      (g) =>
        `    <GROUP NAME="${esc(g.name)}" RESERVEDNAME="${esc(g.name)}">\r\n` +
        `     <PARENT TYPE="String">${esc(g.parent)}</PARENT>\r\n` +
        `     <CLOSINGBALANCE TYPE="Amount">${amt(g.closing)}</CLOSINGBALANCE>\r\n` +
        '    </GROUP>\r\n',
    ),
  );
}

/** The contact details and credit period an import set on a ledger, in the tags TallyPrime uses. */
function ledgerContact(edit) {
  if (!edit) return '';
  const line = (name, value, type = 'String') => (value ? `     <${name} TYPE="${type}">${esc(value)}</${name}>\r\n` : '');
  return line('EMAIL', edit.email) + line('EMAILCC', edit.emailCc) + line('LEDGERMOBILE', edit.mobile) + line('LEDGERPHONE', edit.phone) + line('BILLCREDITPERIOD', edit.creditPeriod, 'Time');
}

function ledgerCollection(request, b) {
  // Party ledgers when the TDL filter asks for debtors/creditors, else every ledger (optionally one name or group).
  const parties = /GroupSundryDebtors|GroupSundryCreditors/i.test(request);
  const name = filterValue(request, 'Name');
  // `$Parent = "A" OR $Parent = "B"` (the Cash & Bank page asks for the ledgers under three groups at once).
  const parents = [...unesc(request).matchAll(/\$Parent\s*=\s*"([^"]*)"/gi)].map((m) => m[1].toLowerCase());
  const list = (parties ? partyLedgers(b) : allLedgers(b)).filter(
    (l) => (name == null || l.name.toLowerCase() === name.toLowerCase()) && (!parents.length || parents.includes(l.parent.toLowerCase())),
  );
  return collectionEnvelope(
    list.map(
      (l) =>
        `    <LEDGER NAME="${esc(l.name)}" RESERVEDNAME="">\r\n` +
        `     <PARENT TYPE="String">${esc(l.parent)}</PARENT>\r\n` +
        `     <CLOSINGBALANCE TYPE="Amount">${amt(l.closing)}</CLOSINGBALANCE>\r\n` +
        (l.primary ? `     <DASHPRIMARY TYPE="String">${esc(l.primary)}</DASHPRIMARY>\r\n` : '') +
        ledgerContact(b.imports?.ledgerEdits?.[l.name]) +
        '    </LEDGER>\r\n',
    ),
  );
}

function stockItemCollection(request, b) {
  // Tally signs stock values like ledger balances: stock on hand is a debit, so negative.
  const name = filterValue(request, 'Name');
  return collectionEnvelope(
    stockSummary(b)
      .filter((s) => name == null || s.name.toLowerCase() === name.toLowerCase())
      .map(
      (s) =>
        `    <STOCKITEM NAME="${esc(s.name)}" RESERVEDNAME="">\r\n` +
        `     <PARENT TYPE="String">${esc(s.group)}</PARENT>\r\n` +
        `     <CATEGORY TYPE="String">${esc(s.category)}</CATEGORY>\r\n` +
        `     <BASEUNITS TYPE="String">${esc(s.unit)}</BASEUNITS>\r\n` +
        `     <CLOSINGBALANCE TYPE="Quantity"> ${s.qty} ${esc(s.unit)}</CLOSINGBALANCE>\r\n` +
        `     <CLOSINGRATE TYPE="Rate">${amt(s.rate)}/${esc(s.unit)}</CLOSINGRATE>\r\n` +
        `     <CLOSINGVALUE TYPE="Amount">${amt(-s.value)}</CLOSINGVALUE>\r\n` +
        '    </STOCKITEM>\r\n',
    ),
  );
}

function unitCollection(request, b) {
  const name = filterValue(request, 'Name');
  const units = [...new Set([...stockSummary(b).map((s) => s.unit), ...(b.imports?.units ?? [])])];
  return collectionEnvelope(units.filter((u) => name == null || u.toLowerCase() === name.toLowerCase()).map((u) => `    <UNIT NAME="${esc(u)}" RESERVEDNAME="">\r\n     <NAME TYPE="String">${esc(u)}</NAME>\r\n    </UNIT>\r\n`));
}

function stockGroupCollection(request, b) {
  const name = filterValue(request, 'Name');
  const groups = [...new Set([...stockSummary(b).map((s) => s.group), ...(b.imports?.stockGroups ?? [])])];
  return collectionEnvelope(
    groups
      .filter((g) => name == null || g.toLowerCase() === name.toLowerCase())
      .map((g) => `    <STOCKGROUP NAME="${esc(g)}" RESERVEDNAME="">\r\n     <PARENT TYPE="String"></PARENT>\r\n    </STOCKGROUP>\r\n`),
  );
}

function billAllocations(allocations, billType, sign, creditDays) {
  return (allocations ?? [])
    .map(
      (a) =>
        '      <BILLALLOCATIONS.LIST>\r\n' +
        `       <NAME>${esc(a.ref)}</NAME>\r\n` +
        `       <BILLTYPE>${a.type ?? billType}</BILLTYPE>\r\n` +
        (creditDays ? `       <BILLCREDITPERIOD P="${creditDays} Days">${creditDays} Days</BILLCREDITPERIOD>\r\n` : '') +
        `       <AMOUNT>${amt(sign * a.amount)}</AMOUNT>\r\n` +
        '      </BILLALLOCATIONS.LIST>\r\n',
    )
    .join('');
}

function ledgerEntry(name, amount, inner = '') {
  return (
    '     <ALLLEDGERENTRIES.LIST>\r\n' +
    `      <LEDGERNAME>${esc(name)}</LEDGERNAME>\r\n` +
    `      <ISDEEMEDPOSITIVE>${amount < 0 ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>\r\n` +
    `      <AMOUNT>${amt(amount)}</AMOUNT>\r\n` +
    inner +
    '     </ALLLEDGERENTRIES.LIST>\r\n'
  );
}

/** Stock lines of a sales invoice (only when the request fetches them). */
function inventoryEntries(lines) {
  return lines.items
    .map(
      (it) =>
        '     <ALLINVENTORYENTRIES.LIST>\r\n' +
        `      <STOCKITEMNAME>${esc(it.name)}</STOCKITEMNAME>\r\n` +
        `      <GSTHSNNAME>${it.hsn}</GSTHSNNAME>\r\n` +
        `      <RATE>${amt(it.rate)}/${it.unit}</RATE>\r\n` +
        `      <AMOUNT>${amt(it.amount)}</AMOUNT>\r\n` +
        `      <ACTUALQTY> ${it.qty} ${it.unit}</ACTUALQTY>\r\n` +
        `      <BILLEDQTY> ${it.qty} ${it.unit}</BILLEDQTY>\r\n` +
        '      <BATCHALLOCATIONS.LIST>\r\n       <BATCHNAME>Primary Batch</BATCHNAME>\r\n      </BATCHALLOCATIONS.LIST>\r\n' +
        '     </ALLINVENTORYENTRIES.LIST>\r\n',
    )
    .join('');
}

/** The ledger entries of a voucher that was imported, exactly as they were sent. */
function importedEntries(v) {
  return v.entries
    .map((e) => {
      const bills = e.allocations
        .map(
          (a) =>
            '      <BILLALLOCATIONS.LIST>\r\n' +
            `       <NAME>${esc(a.ref)}</NAME>\r\n` +
            `       <BILLTYPE>${esc(a.type)}</BILLTYPE>\r\n` +
            (a.days ? `       <BILLCREDITPERIOD P="${a.days} Days">${a.days} Days</BILLCREDITPERIOD>\r\n` : '') +
            `       <AMOUNT>${amt(a.amount)}</AMOUNT>\r\n` +
            '      </BILLALLOCATIONS.LIST>\r\n',
        )
        .join('');
      const bank = e.bankType
        ? '      <BANKALLOCATIONS.LIST>\r\n' + `       <TRANSACTIONTYPE>${esc(e.bankType)}</TRANSACTIONTYPE>\r\n` + `       <AMOUNT>${amt(e.amount)}</AMOUNT>\r\n` + '      </BANKALLOCATIONS.LIST>\r\n'
        : '';
      return ledgerEntry(e.ledger, e.amount, bills + bank);
    })
    .join('');
}

/** Ledger entries as Tally exports them (debit = negative). */
function voucherEntries(v) {
  if (v.imported) return importedEntries(v);
  const a = v.amount;
  switch (v.type) {
    case 'Sales': {
      const lines = invoiceLines(v);
      return (
        ledgerEntry(v.party, -a, billAllocations(v.allocations, 'New Ref', -1, v.creditDays)) +
        ledgerEntry('Sales Accounts', lines.taxable) +
        lines.taxes.map((t) => ledgerEntry(t.ledger, t.amount)).join('')
      );
    }
    case 'Purchase':
      return ledgerEntry(v.party, a, billAllocations(v.allocations, 'New Ref', 1, v.creditDays)) + ledgerEntry('Purchase Accounts', -a);
    case 'Receipt': {
      const cash = v.mode === 'Cash';
      const bank = cash
        ? ''
        : '      <BANKALLOCATIONS.LIST>\r\n' +
          `       <TRANSACTIONTYPE>${esc(v.mode ?? 'Others')}</TRANSACTIONTYPE>\r\n` +
          `       <AMOUNT>${amt(-a)}</AMOUNT>\r\n` +
          '      </BANKALLOCATIONS.LIST>\r\n';
      return ledgerEntry(cash ? 'Cash' : 'Main Current Account', -a, bank) + ledgerEntry(v.party, a, billAllocations(v.allocations, 'Agst Ref', 1));
    }
    case 'Payment':
      return ledgerEntry(v.party, -a, billAllocations(v.allocations, 'Agst Ref', -1)) + ledgerEntry('Main Current Account', a);
    case 'Debit Note':
      return ledgerEntry(v.party, -a, billAllocations(v.allocations, 'Agst Ref', -1)) + ledgerEntry('Purchase Returns', a);
    default:
      return '';
  }
}

/** Buyer and dispatch fields Tally keeps on a sales voucher. */
function salesHeader(v) {
  const buyer = customerProfile(v.party);
  return (
    `     <PARTYGSTIN>${buyer.gstin}</PARTYGSTIN>\r\n` +
    `     <STATENAME>${esc(buyer.state)}</STATENAME>\r\n` +
    `     <PLACEOFSUPPLY>${esc(buyer.state)}</PLACEOFSUPPLY>\r\n` +
    `     <BASICBUYERNAME>${esc(v.party)}</BASICBUYERNAME>\r\n` +
    '     <BASICBUYERADDRESS.LIST TYPE="String">\r\n' +
    buyer.address.map((line) => `      <BASICBUYERADDRESS>${esc(line)}</BASICBUYERADDRESS>\r\n`).join('') +
    '     </BASICBUYERADDRESS.LIST>\r\n' +
    `     <BASICDUEDATEOFPYMT>${v.creditDays} Days</BASICDUEDATEOFPYMT>\r\n`
  );
}

/** As in the real TallyPrime: on a receipt or payment typed there, the party field is the cash or bank account. */
const partyField = (v) => (!v.imported && /^(Receipt|Payment)$/.test(v.type) ? (v.mode === 'Cash' && v.type === 'Receipt' ? 'Cash' : 'Main Current Account') : v.party);

function voucherCollection(request, b) {
  const from = tag(request, 'SVFROMDATE');
  const to = tag(request, 'SVTODATE');
  // Honour a `$VoucherNumber = "..."` filter, used to fetch one invoice.
  const number = unesc(request).match(/\$VoucherNumber\s*=\s*"([^"]*)"/i)?.[1];
  const withInventory = /AllInventoryEntries/i.test(request);
  const type = filterValue(request, 'VoucherTypeName');
  const list = b.vouchers.filter((v) => {
    const d = ymd(v.date);
    return (!from || d >= from) && (!to || d <= to) && (number == null || v.number === number) && (type == null || v.type.toLowerCase() === type.toLowerCase());
  });
  return collectionEnvelope(
    list.map(
      (v) =>
        `    <VOUCHER VCHTYPE="${esc(v.type)}" ACTION="Create">\r\n` +
        `     <DATE TYPE="Date">${ymd(v.date)}</DATE>\r\n` +
        `     <VOUCHERTYPENAME TYPE="String">${esc(v.type)}</VOUCHERTYPENAME>\r\n` +
        `     <VOUCHERNUMBER TYPE="String">${esc(v.number)}</VOUCHERNUMBER>\r\n` +
        (v.reference ? `     <REFERENCE TYPE="String">${esc(v.reference)}</REFERENCE>\r\n` : '') +
        `     <PARTYLEDGERNAME TYPE="String">${esc(partyField(v))}</PARTYLEDGERNAME>\r\n` +
        `     <AMOUNT TYPE="Amount">${amt(v.amount)}</AMOUNT>\r\n` +
        (v.cancelled ? '     <ISCANCELLED TYPE="Logical">Yes</ISCANCELLED>\r\n' : '') +
        (v.optional ? '     <ISOPTIONAL TYPE="Logical">Yes</ISOPTIONAL>\r\n' : '') +
        (withInventory && v.type === 'Sales' && !v.imported ? salesHeader(v) + inventoryEntries(invoiceLines(v)) : '') +
        voucherEntries(v) +
        '    </VOUCHER>\r\n',
    ),
  );
}

function companyCollection(b) {
  return collectionEnvelope([
    `    <COMPANY NAME="${esc(b.company.name)}" RESERVEDNAME="">\r\n` +
      `     <NAME TYPE="String">${esc(b.company.name)}</NAME>\r\n` +
      `     <BOOKSFROM TYPE="Date">${ymd(b.company.booksFrom)}</BOOKSFROM>\r\n` +
      '     <ADDRESS.LIST TYPE="String">\r\n' +
      COMPANY_INFO.address.map((line) => `      <ADDRESS>${esc(line)}</ADDRESS>\r\n`).join('') +
      '     </ADDRESS.LIST>\r\n' +
      `     <STATENAME>${esc(COMPANY_INFO.state)}</STATENAME>\r\n` +
      `     <PINCODE>${COMPANY_INFO.pincode}</PINCODE>\r\n` +
      `     <GSTREGISTRATIONNUMBER>${COMPANY_INFO.gstin}</GSTREGISTRATIONNUMBER>\r\n` +
      '    </COMPANY>\r\n',
  ]);
}

// --------------------------------------------------------------- dispatch

function handleTallyRequest(xml) {
  const b = currentBooks();

  const company = tag(xml, 'SVCURRENTCOMPANY');
  if (company && company.toLowerCase() !== COMPANY_NAME.toLowerCase()) {
    return lineError(`Could not set 'SVCurrentCompany' to '${company}'`);
  }

  // Import: vouchers and masters written into the company.
  if (/<TALLYREQUEST>\s*Import/i.test(xml)) {
    const result = handleImport(xml, b);
    if (result.changed) books = freshBooks();
    console.log(`[mock-tally] import: ${result.summary}`);
    return result.xml;
  }

  const report = tag(xml, 'REPORTNAME');
  if (report) {
    if (/^bills receivable$/i.test(report)) return billsReport(b.receivables, 'receivable');
    if (/^bills payable$/i.test(report)) return billsReport(b.payables, 'payable');
    return lineError(`Could not find Report '${report}'!`);
  }

  const collection = xml.match(/<COLLECTION\b[^>]*>[\s\S]*?<TYPE>\s*([^<]+?)\s*<\/TYPE>/i);
  switch (collection?.[1].toLowerCase()) {
    case 'group':
      return groupCollection(xml, b);
    case 'ledger':
      return ledgerCollection(xml, b);
    case 'voucher':
      return voucherCollection(xml, b);
    case 'company':
      return companyCollection(b);
    case 'stockitem':
      return stockItemCollection(xml, b);
    case 'unit':
      return unitCollection(xml, b);
    case 'stockgroup':
      return stockGroupCollection(xml, b);
    case 'godown':
      return collectionEnvelope(['Main Location', 'Warehouse'].map((n) => `    <GODOWN NAME="${esc(n)}" RESERVEDNAME="">\r\n     <NAME TYPE="String">${esc(n)}</NAME>\r\n    </GODOWN>\r\n`));
    case 'vouchertype':
      // The voucher types made under Sales.
      return collectionEnvelope(['Sales', 'Export Sales'].map((n) => `    <VOUCHERTYPE NAME="${esc(n)}" RESERVEDNAME="">\r\n     <PARENT TYPE="String">Sales</PARENT>\r\n    </VOUCHERTYPE>\r\n`));
    default:
      return '<RESPONSE>Unknown Request, cannot be processed</RESPONSE>';
  }
}

// ------------------------------------------------------------------- HTTP

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, body, type = 'text/xml; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

const sendJson = (res, status, data) => send(res, status, JSON.stringify(data, null, 2), 'application/json');

const server = http.createServer(async (req, res) => {
  const { pathname } = new URL(req.url, 'http://localhost');
  try {
    if (req.method === 'GET' && pathname === '/') {
      return send(res, 200, '<RESPONSE>TallyPrime Server is Running</RESPONSE>');
    }

    if (req.method === 'POST' && pathname === '/') {
      const xml = await readBody(req);
      const response = handleTallyRequest(xml);
      const what = tag(xml, 'REPORTNAME') ?? `collection ${xml.match(/<COLLECTION\b[^>]*>[\s\S]*?<TYPE>([^<]+)/i)?.[1] ?? '?'}`;
      if (process.env.MOCK_TALLY_LOG) console.log(`[mock-tally] ${what} -> ${response.length} bytes`);
      return send(res, 200, response);
    }

    if (req.method === 'POST' && pathname === '/__mock/receipt') {
      const raw = await readBody(req);
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        return sendJson(res, 400, { error: 'Body must be JSON, e.g. {"amount": 250000}' });
      }
      const result = applyReceipt(currentBooks(), body.amount, body.mode);
      console.log(`[mock-tally] receipt of ₹${result.applied} from ${result.settled[0].party}`);
      return sendJson(res, 200, { ok: true, ...result, books: summary(books) });
    }

    if (req.method === 'POST' && pathname === '/__mock/invoice') {
      const raw = await readBody(req);
      let body;
      try {
        body = JSON.parse(raw || '{}');
      } catch {
        return sendJson(res, 400, { error: 'Body must be JSON, e.g. {"party":"Saxena Foods","amount":500000,"daysAgo":24,"creditDays":30}' });
      }
      const invoice = applyInvoice(currentBooks(), body);
      console.log(`[mock-tally] invoice ${invoice.ref} for ${invoice.party}`);
      return sendJson(res, 200, { ok: true, invoice, books: summary(books) });
    }

    if (req.method === 'POST' && pathname === '/__mock/reset') {
      resetState();
      books = freshBooks();
      console.log('[mock-tally] books reset');
      return sendJson(res, 200, { ok: true, books: summary(books) });
    }

    if (req.method === 'GET' && pathname === '/__mock/imported') {
      return sendJson(res, 200, importedState());
    }

    if (req.method === 'GET' && pathname === '/__mock/state') {
      return sendJson(res, 200, { ...summary(currentBooks()), imported: importedCounts() });
    }

    send(res, 404, '<RESPONSE>Not found</RESPONSE>');
  } catch (err) {
    if (pathname.startsWith('/__mock')) return sendJson(res, 400, { error: err.message });
    send(res, 500, lineError(err.message));
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`[mock-tally] Port ${PORT} is already in use. Is TallyPrime (or another mock) running?`);
    process.exit(1);
  }
  throw err;
});

server.listen(PORT, () => {
  const s = summary(books);
  console.log(`[mock-tally] TallyPrime mock for "${s.company}" listening on http://localhost:${PORT}`);
});
