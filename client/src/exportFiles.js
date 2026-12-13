// Exports for tables: a real Excel file (.xlsx) and a printable PDF, with no extra libraries.

// ------------------------------------------------------------------ Excel

const enc = new TextEncoder();

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const u16 = (v) => [v & 255, (v >>> 8) & 255];
const u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];

/** A .zip with the files stored as they are (an .xlsx is a zip of XML files). */
function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, text } of files) {
    const nameBytes = enc.encode(name);
    const data = enc.encode(text);
    const crc = crc32(data);
    const common = [...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(data.length), ...u32(data.length), ...u16(nameBytes.length), ...u16(0)];
    const local = new Uint8Array([0x50, 0x4b, 3, 4, ...u16(20), ...common, ...nameBytes]);
    parts.push(local, data);
    central.push(new Uint8Array([0x50, 0x4b, 1, 2, ...u16(20), ...u16(20), ...common, ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...nameBytes]));
    offset += local.length + data.length;
  }
  const centralSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array([0x50, 0x4b, 5, 6, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(centralSize), ...u32(offset), ...u16(0)]);
  return new Blob([...parts, ...central, end], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// Characters XML cannot hold are dropped.
// eslint-disable-next-line no-control-regex
const xml = (s) => String(s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function columnName(i) {
  let n = i + 1;
  let s = '';
  while (n > 0) {
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

// A cell is a string or number, or { value, bold: true } for a bold one.
const cellValue = (cell) => (cell && typeof cell === 'object' ? cell.value : cell);

function sheetXml(rows) {
  const widths = rows[0].map((_, c) => Math.min(42, Math.max(10, ...rows.map((r) => String(cellValue(r[c]) ?? '').length + 2))));
  const body = rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          const ref = `${columnName(c)}${r + 1}`;
          const value = cellValue(cell);
          const bold = r === 0 || Boolean(cell && typeof cell === 'object' && cell.bold);
          if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}" s="${bold ? 3 : 2}"><v>${value}</v></c>`;
          return `<c r="${ref}" t="inlineStr"${bold ? ' s="1"' : ''}><is><t xml:space="preserve">${xml(value ?? '')}</t></is></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' +
    `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` +
    `<sheetData>${body}</sheetData></worksheet>`
  );
}

const STYLES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="4">' +
  '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>' +
  '<xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>' +
  '<xf numFmtId="4" fontId="1" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1"/>' +
  '</cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

function save(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Builds the .xlsx file for `rows` (first row = headings; numbers stay numbers; `{ value, bold }` makes a bold cell). */
export function buildXlsx(rows, sheetName = 'Sheet1') {
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
  return zip([
    {
      name: '[Content_Types].xml',
      text:
        `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    },
    {
      name: '_rels/.rels',
      text: `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    },
    {
      name: 'xl/workbook.xml',
      text: `${HEAD}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${REL}"><sheets><sheet name="${xml(sheetName).slice(0, 31)}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      text:
        `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/>` +
        `<Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`,
    },
    { name: 'xl/styles.xml', text: STYLES },
    { name: 'xl/worksheets/sheet1.xml', text: sheetXml(rows) },
  ]);
}

/** Downloads `rows` as an Excel file. */
export function downloadXlsx(filename, rows, sheetName) {
  save(buildXlsx(rows, sheetName), filename);
}

// -------------------------------------------------------------------- PDF

const html = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function tableRow(row, columns, align) {
  if (!Array.isArray(row) && row.section != null) return `<tr class="sec"><td colspan="${columns}">${html(row.section)}</td></tr>`;
  const cells = Array.isArray(row) ? row : row.cells;
  return `<tr${row.bold ? ' class="bold"' : ''}>${cells.map((c, i) => `<td${align(i)}>${html(c)}</td>`).join('')}</tr>`;
}

/**
 * Opens a print-ready page of the table; its print dialog is where "Save as PDF" is chosen.
 * `numeric` lists the column numbers to right-align. A row is an array of cells, `{ cells, bold: true }`
 * for a bold row (totals), or `{ section: 'text' }` for a heading that spans the table.
 * Returns false if the browser blocked the window.
 * Call it straight from a click, or the browser treats the new window as a pop-up and blocks it.
 */
export function printPdf({ title, subtitle = '', head, rows, numeric = [] }) {
  const align = (i) => (numeric.includes(i) ? ' class="num"' : '');
  const page =
    `<!doctype html><html><head><meta charset="utf-8"><title>${html(title)}</title><style>
      @page { size: A4 landscape; margin: 12mm; }
      body { margin: 0; font: 12px/1.45 Arial, Helvetica, sans-serif; color: #151a2d; }
      h1 { margin: 0 0 2px; font-size: 18px; }
      p { margin: 0 0 12px; color: #555b75; }
      table { width: 100%; border-collapse: collapse; }
      thead { display: table-header-group; }
      th { padding: 6px 8px; background: #2b3990; color: #fff; font-size: 11px; text-align: left; }
      td { padding: 5px 8px; border-bottom: 1px solid #dfe2ee; }
      tr { page-break-inside: avoid; }
      tr.sec td { padding-top: 12px; background: #eef0fb; border-bottom: 0; font-weight: 700; color: #232d93; }
      tr.bold td { font-weight: 700; background: #f6f7fb; }
      .num { text-align: right; white-space: nowrap; }
    </style></head><body>
      <h1>${html(title)}</h1><p>${html(subtitle)}</p>
      <table><thead><tr>${head.map((h, i) => `<th${align(i)}>${html(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => tableRow(r, head.length, align)).join('')}</tbody></table>
      <script>addEventListener('load', function () { setTimeout(function () { print(); }, 250); });</script>
    </body></html>`;
  const url = URL.createObjectURL(new Blob([page], { type: 'text/html;charset=utf-8' }));
  const win = window.open(url, '_blank');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  if (!win) return false;
  win.opener = null;
  return true;
}
