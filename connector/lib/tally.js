// Talking to the TallyPrime on this PC: plain HTTP + XML, the same as the dashboard does directly.

const decodeEntities = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const escapeXml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A readable reason for a failed call to TallyPrime. */
export function describeFailure(err, url) {
  const code = err.cause?.code ?? err.code;
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return { code: 'TIMEOUT', message: `TallyPrime did not answer in time at ${url}.` };
  if (code === 'ECONNREFUSED') {
    return { code, message: `Cannot reach TallyPrime at ${url}. Open TallyPrime with a company loaded and switch its server on (F1 > Settings > Connectivity).` };
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return { code, message: `Cannot find the TallyPrime address ${url}.` };
  return { code: code ?? 'NETWORK', message: `Could not talk to TallyPrime at ${url}: ${err.cause?.message ?? err.message}` };
}

/**
 * Is TallyPrime's server answering here? ("TallyPrime Server is Running")
 * TallyPrime does one thing at a time, so it can stay silent for a while when it is busy with a report or waiting
 * for a click on a message box: the default wait is long, and a failure says why (`code` is "TIMEOUT" when it was
 * only silent, anything else when nothing answered at all).
 */
export async function ping(url, timeoutMs = 15000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    return /running/i.test(text) ? { ok: true } : { ok: false, code: 'NOTTALLY', error: `${url} answered, but not like TallyPrime ("${text.replace(/<[^>]+>/g, '').trim().slice(0, 60)}").` };
  } catch (err) {
    const { code, message } = describeFailure(err, url);
    return { ok: false, code, error: message };
  }
}

/** Sends one XML request and returns TallyPrime's answer as raw bytes. Throws with { code, message }. */
export async function post(url, xml, timeoutMs) {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8' },
      body: xml,
      signal: AbortSignal.timeout(Math.max(1000, timeoutMs)),
    });
  } catch (err) {
    const { code, message } = describeFailure(err, url);
    throw Object.assign(new Error(message), { code });
  }
  if (!res.ok) throw Object.assign(new Error(`TallyPrime returned HTTP ${res.status} ${res.statusText}`.trim()), { code: 'HTTP' });
  return Buffer.from(await res.arrayBuffer());
}

/**
 * Points a request from the dashboard at one company (the first one added on My Companies). A request that already
 * names its company is left alone, so a company chosen in the dashboard's own settings always wins.
 */
export function withCompany(xml, company) {
  if (!company || /<SVCURRENTCOMPANY\b/i.test(xml)) return xml;
  const tag = `<SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>`;
  if (/<STATICVARIABLES>/i.test(xml)) return xml.replace(/<STATICVARIABLES>/i, (m) => m + tag);
  // Masters are imported with a REQUESTDESC, vouchers and reports with a DESC.
  if (/<\/REQUESTDESC>/i.test(xml)) return xml.replace(/<\/REQUESTDESC>/i, (m) => `<STATICVARIABLES>${tag}</STATICVARIABLES>${m}`);
  if (/<DESC>/i.test(xml)) return xml.replace(/<DESC>/i, (m) => `${m}<STATICVARIABLES>${tag}</STATICVARIABLES>`);
  return xml;
}

const text = (buffer) => (buffer[0] === 0xff && buffer[1] === 0xfe ? buffer.subarray(2).toString('utf16le') : buffer.toString('utf8'));

const collection = (name, type, fetchFields, company) =>
  '<ENVELOPE><HEADER><VERSION>1</VERSION><TALLYREQUEST>Export</TALLYREQUEST>' +
  `<TYPE>Collection</TYPE><ID>${name}</ID></HEADER><BODY><DESC>` +
  `<STATICVARIABLES><SVEXPORTFORMAT>$$SysName:XML</SVEXPORTFORMAT>${company ? `<SVCURRENTCOMPANY>${escapeXml(company)}</SVCURRENTCOMPANY>` : ''}</STATICVARIABLES>` +
  `<TDL><TDLMESSAGE><COLLECTION NAME="${name}" ISMODIFY="No"><TYPE>${type}</TYPE><FETCH>${fetchFields}</FETCH></COLLECTION></TDLMESSAGE></TDL>` +
  '</DESC></BODY></ENVELOPE>';

/** The companies TallyPrime has open: [{ name, gstin }]. */
export async function listCompanies(url) {
  const xml = text(await post(url, collection('TcCompanies', 'Company', 'Name, GSTRegistrationNumber', ''), 15000));
  const found = [];
  for (const block of xml.match(/<COMPANY\b[\s\S]*?<\/COMPANY>/g) ?? []) {
    const name = block.match(/<COMPANY\b[^>]*\bNAME="([^"]*)"/)?.[1] ?? block.match(/<NAME\b[^>]*>([^<]*)<\/NAME>/)?.[1];
    if (!name) continue;
    const gstin = block.match(/<GSTREGISTRATIONNUMBER\b[^>]*>([^<]*)</)?.[1] ?? '';
    found.push({ name: decodeEntities(name.trim()), gstin: decodeEntities(gstin.trim()) });
  }
  return found;
}

/** How many ledgers one company has, or null if TallyPrime would not say. */
export async function ledgerCount(url, company) {
  try {
    const xml = text(await post(url, collection('TcLedgers', 'Ledger', 'Name', company), 20000));
    if (/<LINEERROR>/i.test(xml)) return null;
    return (xml.match(/<LEDGER\b/g) ?? []).length;
  } catch {
    return null;
  }
}
