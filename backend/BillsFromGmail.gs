/**
 * HOME INSIGHTS — BILLS FROM GMAIL
 *
 * Finds past bill emails in Gmail, saves each PDF to a Drive folder, reads the PDF's text and
 * writes one row per bill to a "Bills" sheet in the shared spreadsheet. Safe to run again: bills
 * already in the sheet are skipped, so if a run stops at the time limit just run it again.
 *
 * Gmail access is READ-ONLY: it uses the Gmail API service with the gmail.readonly permission,
 * pinned in appsscript.json (see backend/appsscript.oauthScopes.json), so it cannot send, change
 * or delete mail.
 *
 * Setup (once), in the shared backend Apps Script project:
 *   1. Add this file (File + > Script, name it BillsFromGmail).
 *   2. Services (+, left sidebar): add Drive API (turns each PDF into text) and Gmail API.
 *   3. Add the "oauthScopes" list to appsscript.json (Project Settings > Show "appsscript.json").
 *   4. Run extractBillsFromGmail and approve the permissions.
 *   5. Run printWaterBillsForSite and copy the log output to Claude to update the site's
 *      bill history. The "Bills" sheet also keeps every figure with a link to its PDF.
 *
 * Nothing here is sent anywhere outside your own Google account.
 */

const BILL_SOURCES = [
  {
    key: 'water',
    name: 'Yarra Valley Water',
    query: 'from:(yvw.com.au) has:attachment filename:pdf',
    parse: parseYvwBill_
  },
  {
    key: 'council',
    name: 'Merri-bek council rates',
    query: '(from:(merri-bek.vic.gov.au) OR from:(enotices.com.au) OR from:(moreland.vic.gov.au)) has:attachment filename:pdf',
    parse: parseCouncilNotice_
  }
  // To add gas or electricity later, add { key, name, query, parse } here.
];

const BILL_HEADERS = ['source', 'issueDate', 'periodStart', 'periodEnd', 'days', 'total',
  'usageCharges', 'usageKl', 'usagePerKl', 'waterSupply', 'sewerage', 'waterways', 'parks',
  'details', 'emailDate', 'subject', 'file', 'fileUrl', 'messageId', 'parsed'];
const BILL_FOLDER = 'Home Insights bills';
const BILL_RUN_LIMIT_MS = 5 * 60 * 1000; // stay inside the 6-minute Apps Script limit

function extractBillsFromGmail() {
  const started = Date.now(), sheet = billsSheet_(), seen = existingBillKeys_(sheet);
  const folder = driveFolder_(BILL_FOLDER);
  let added = 0, skipped = 0, failed = 0, stoppedEarly = false;

  sources: for (const source of BILL_SOURCES) {
    const sub = driveFolder_(source.name, folder);
    let pageToken;
    do {
      const page = Gmail.Users.Messages.list('me', { q: source.query, maxResults: 100, pageToken });
      pageToken = page.nextPageToken;
      for (const { id } of page.messages || []) {
        if (Date.now() - started > BILL_RUN_LIMIT_MS) { stoppedEarly = true; break sources; }
        const parts = pdfParts_(id);
        if (parts.every(part => seen.has(`${id}|${part.filename}`))) { skipped += parts.length; continue; }
        const message = gmailMessage_(id);
        for (const part of parts) {
          const key = `${id}|${part.filename}`;
          if (seen.has(key)) { skipped++; continue; }
          try {
            const file = savePdf_(sub, message.date, part.filename, attachmentBlob_(id, part));
            const fields = source.parse(pdfText_(file)) || {};
            const row = Object.assign({
              source: source.key, emailDate: billDateKey_(message.date), subject: message.subject,
              file: file.getName(), fileUrl: file.getUrl(), messageId: key,
              parsed: fields.total && (fields.usageCharges || fields.details) ? 'yes' : 'check PDF'
            }, fields);
            if (row.details && typeof row.details !== 'string') row.details = JSON.stringify(row.details);
            sheet.appendRow(BILL_HEADERS.map(h => row[h] === undefined ? '' : row[h]));
            seen.add(key); added++;
          } catch (error) {
            failed++; Logger.log(`Could not read "${part.filename}" from ${message.date}: ${error.message}`);
          }
        }
      }
    } while (pageToken);
  }
  sortBills_(sheet);
  Logger.log(`Bills: ${added} added, ${skipped} already in the sheet, ${failed} failed.` +
    (stoppedEarly ? ' Stopped at the time limit: run extractBillsFromGmail again to continue.' : ' Done.'));
}

/** Logs water bills in the format the site's bill history uses. Copy the output to Claude. */
function printWaterBillsForSite() {
  // The same bill can arrive twice (e.g. a reminder): keep one per issue date and total.
  const unique = new Map();
  readBills_().filter(r => r.source === 'water' && r.total).forEach(r => unique.set(`${r.issueDate}|${r.total}`, r));
  const rows = [...unique.values()];
  const lines = rows.map(r => `['${r.periodEnd || r.issueDate}',${Number(r.total).toFixed(2)}]` +
    `  // issued ${r.issueDate}; usage ${r.usageKl || '?'} kL = $${r.usageCharges || '?'}; ` +
    `service: supply ${r.waterSupply || '?'}, sewerage ${r.sewerage || '?'}, waterways ${r.waterways || '?'}, parks ${r.parks || '?'}`);
  Logger.log(`${rows.length} water bills:\n${lines.join('\n')}`);
  const unparsed = readBills_().filter(r => r.parsed !== 'yes');
  if (unparsed.length) Logger.log(`${unparsed.length} PDFs could not be read automatically; see the "Bills" sheet (parsed = check PDF).`);
}

/**
 * Council rate notices: logs what was read into the Bills sheet, then lists every council email
 * (with or without a PDF) so notices sent as eNotices download links can be found too.
 * Copy the output to Claude.
 */
function printCouncilBillsForSite() {
  const kind = r => /rate|instal|valuation|notice/i.test(`${r.subject} ${r.file}`) && !/receipt|animal|registration|acknowledg/i.test(`${r.subject} ${r.file}`) ? 0 : 1;
  const rows = readBills_().filter(r => r.source === 'council').sort((x, y) => kind(x) - kind(y) || String(x.emailDate).localeCompare(String(y.emailDate)));
  Logger.log(`${rows.length} council PDFs in the Bills sheet:\n` + rows.map(r =>
    `${r.emailDate} | ${r.subject} | ${r.file} | issued ${r.issueDate || '?'} | period ${r.periodStart || '?'} to ${r.periodEnd || '?'} | total ${r.total || '?'} | parsed ${r.parsed} | ${r.details || ''}`).join('\n'));

  // Rate notices sent as eNotices download links have no PDF attached. List those emails only,
  // reading headers (cheap) and pausing between calls to stay inside Gmail's per-minute quota.
  const attached = new Set();
  const ids = query => { const out = []; let token; do { const p = Gmail.Users.Messages.list('me', { q: query, maxResults: 100, pageToken: token }); token = p.nextPageToken; (p.messages || []).forEach(m => out.push(m.id)); } while (token && out.length < 300); return out; };
  ids('from:(enotices.com.au) has:attachment').forEach(id => attached.add(id));
  const lines = ids('from:(enotices.com.au) OR subject:("rate notice" OR "rates notice" OR "valuation and rate")').map(id => {
    Utilities.sleep(60);
    const m = Gmail.Users.Messages.get('me', id, { format: 'metadata', metadataHeaders: ['From', 'Subject'] });
    const header = name => (((m.payload && m.payload.headers) || []).find(h => h.name.toLowerCase() === name) || {}).value || '';
    const domain = (header('from').match(/@([^>\s]+)/) || [])[1] || '';
    return `${billDateKey_(new Date(Number(m.internalDate)))} | ${domain} | ${header('subject')} | ${attached.has(id) ? 'PDF attached' : 'no attachment (link?)'}`;
  }).sort();
  Logger.log(`${lines.length} rate-notice emails (date | sender domain | subject | attachment):\n${lines.join('\n')}`);
}

// ---------- Parsers ----------

const MONTH_INDEX_ = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

/**
 * PDF text rarely keeps labels next to their amounts, so both parsers use the arithmetic instead:
 * the bill's components, in table order, add up to its total. componentsBySum_ finds the run of
 * dollar amounts that does, and names them from the labels in the order they appear.
 */
function componentsBySum_(text, labelPatterns, totalHint) {
  const labels = [];
  labelPatterns.forEach(([name, re]) => { const m = text.match(re); if (m) labels.push({ name, at: m.index }); });
  labels.sort((x, y) => x.at - y.at);
  const amounts = [...text.matchAll(/-?\$\s?([\d,]+\.\d{2})/g)].map(m => (m[0].startsWith('-') ? -1 : 1) * toNumber_(m[1]));
  const near = (x, y) => Math.abs(x - y) < 0.015;
  for (let k = labels.length; k >= 2; k--) {
    for (let i = 0; i + k < amounts.length; i++) {
      const run = amounts.slice(i, i + k), sum = run.reduce((acc, v) => acc + v, 0);
      if (run.some(v => v <= 0)) continue;
      const total = amounts.slice(i + k).find(v => near(v, sum));
      if (total === undefined || (totalHint && !near(total, totalHint))) continue;
      const out = { total: Math.round(sum * 100) / 100 };
      labels.slice(0, k).forEach((label, j) => { out[label.name] = run[j]; });
      return out;
    }
  }
  return null;
}

function parseYvwBill_(text) {
  const t = text.replace(/\s+/g, ' ');
  const issue = t.match(/Issue date:? (\d{1,2} \w{3,9} \d{4})/i);
  const period = t.match(/From (\d{1,2} \w{3,9} \d{4}) ?[-–] ?(\d{1,2} \w{3,9} \d{4})/i);
  const days = t.match(/\((\d{2,3}) days\)/i);
  const steps = [...t.matchAll(/([\d,]+\.\d{3}) ?kL x/gi)].map(m => toNumber_(m[1]));
  const prices = [...t.matchAll(/\$(\d+\.\d{4}) ?=/g)].map(m => +m[1]);
  const hints = [/Amount due:? \$([\d,]+\.\d{2})/i, /Total due:? \$([\d,]+\.\d{2})/i, /Total this bill[^$]{0,60}?\$([\d,]+\.\d{2})/i]
    .map(re => (t.match(re) || [])[1]).filter(Boolean).map(toNumber_);
  const labels = [
    ['usageCharges', /Usage charges/i], ['waterSupply', /Water supply system/i], ['sewerage', /Sewerage system/i],
    ['waterways', /Waterways and drainage/i], ['parks', /Parks(?! charge)/i]
  ];
  // Prefer a run that adds up to the amount due; the bill may also show a previous balance.
  const parts = hints.reduce((found, hint) => found || componentsBySum_(t, labels, hint), null)
    || componentsBySum_(t, labels, 0) || { total: hints[0] || '' };
  return Object.assign({
    issueDate: issue ? textDate_(issue[1]) : '',
    periodStart: period ? textDate_(period[1]) : '',
    periodEnd: period ? textDate_(period[2]) : '',
    days: days ? +days[1] : '',
    usageKl: steps.length ? Math.round(steps.reduce((acc, v) => acc + v, 0) * 1000) / 1000 : '',
    usagePerKl: prices.join(' / ')
  }, parts);
}

function parseCouncilNotice_(text) {
  const t = text.replace(/\s+/g, ' ');
  const period = t.match(/For the period (\d{1,2} \w+ \d{4}) to (\d{1,2} \w+ \d{4})/i);
  const issue = t.match(/DATE OF ISSUE[^\d]{0,40}(\d{2}\/\d{2}\/\d{4})/i);
  const totalHint = (t.match(/Total:? ?\$([\d,]+\.\d{2})/i) || [])[1];
  const items = [
    ['General rubbish', /General Rubbish/i], ['Mixed recycling', /Mixed Recycling/i], ['Food & garden organics', /Food (&|and) Garden/i],
    ['Glass recycling', /Glass Recycling/i], ['Residential rate', /Residential Rate\b/i], ['Municipal charge', /Municipal Charge/i],
    ['ESVF fixed', /ESVF - Residential fixed|Fire Services Property Levy - Fixed|FSPL[^$]{0,20}Fixed/i],
    ['ESVF rate', /ESVF - Residential rate|Fire Services Property Levy - Variable|FSPL[^$]{0,20}Variable/i]
  ];
  const parts = componentsBySum_(t, items, totalHint ? toNumber_(totalHint) : 0);
  const details = parts ? Object.entries(parts).filter(([k]) => k !== 'total') : '';
  return {
    issueDate: issue ? issue[1].split('/').reverse().join('-') : '',
    periodStart: period ? textDate_(period[1]) : '',
    periodEnd: period ? textDate_(period[2]) : '',
    total: parts ? parts.total : (totalHint ? toNumber_(totalHint) : ''),
    details
  };
}

// ---------- Helpers ----------

function billsSheet_() {
  const ss = ss_(); // the shared spreadsheet, defined in Code.gs
  let sheet = ss.getSheetByName('Bills');
  if (!sheet) { sheet = ss.insertSheet('Bills'); sheet.appendRow(BILL_HEADERS); sheet.setFrozenRows(1); }
  return sheet;
}

function existingBillKeys_(sheet) {
  const col = BILL_HEADERS.indexOf('messageId') + 1, last = sheet.getLastRow();
  return new Set(last < 2 ? [] : sheet.getRange(2, col, last - 1, 1).getValues().map(r => String(r[0])));
}

function readBills_() {
  const sheet = billsSheet_(), last = sheet.getLastRow();
  if (last < 2) return [];
  return sheet.getRange(2, 1, last - 1, BILL_HEADERS.length).getValues()
    .map(r => Object.fromEntries(BILL_HEADERS.map((h, i) => [h, r[i] instanceof Date ? billDateKey_(r[i]) : r[i]])));
}

function sortBills_(sheet) {
  const last = sheet.getLastRow();
  if (last > 2) sheet.getRange(2, 1, last - 1, BILL_HEADERS.length).sort([{ column: 1, ascending: true }, { column: 2, ascending: true }]);
}

function driveFolder_(name, parent) {
  const found = parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name);
  return found.hasNext() ? found.next() : (parent ? parent.createFolder(name) : DriveApp.createFolder(name));
}

/** PDF attachment parts of a message (read-only Gmail API). */
function pdfParts_(id) {
  const message = Gmail.Users.Messages.get('me', id, { format: 'full' }), out = [];
  const walk = part => {
    if (!part) return;
    if (part.filename && part.body && part.body.attachmentId &&
        (part.mimeType === 'application/pdf' || /\.pdf$/i.test(part.filename))) out.push(part);
    (part.parts || []).forEach(walk);
  };
  walk(message.payload);
  return out;
}

function gmailMessage_(id) {
  const message = Gmail.Users.Messages.get('me', id, { format: 'metadata', metadataHeaders: ['Subject'] });
  const subject = ((message.payload && message.payload.headers) || []).find(h => /^subject$/i.test(h.name));
  return { date: new Date(Number(message.internalDate)), subject: subject ? subject.value : '' };
}

function attachmentBlob_(id, part) {
  const data = Gmail.Users.Messages.Attachments.get('me', id, part.body.attachmentId).data;
  const bytes = typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data;
  return Utilities.newBlob(bytes, 'application/pdf', part.filename);
}

function savePdf_(folder, date, filename, blob) {
  const name = `${billDateKey_(date)} ${filename}`;
  const existing = folder.getFilesByName(name);
  return existing.hasNext() ? existing.next() : folder.createFile(blob.setName(name));
}

/** PDF text via a temporary Google Doc conversion, exported as text (needs the Drive API service). */
function pdfText_(file) {
  const blob = file.getBlob();
  let doc;
  if (Drive.Files.create) { // Drive API v3
    doc = Drive.Files.create({ name: `tmp ${file.getName()}`, mimeType: 'application/vnd.google-apps.document' }, blob);
  } else { // Drive API v2
    doc = Drive.Files.insert({ title: `tmp ${file.getName()}`, mimeType: 'application/vnd.google-apps.document' }, blob, { ocr: true });
  }
  // Export the temporary doc as plain text through Drive (no Google Docs permission needed).
  try {
    const response = UrlFetchApp.fetch(`https://www.googleapis.com/drive/v3/files/${doc.id}/export?mimeType=text/plain`,
      { headers: { Authorization: `Bearer ${ScriptApp.getOAuthToken()}` }, muteHttpExceptions: true });
    if (response.getResponseCode() !== 200) throw new Error(`Drive export failed (HTTP ${response.getResponseCode()})`);
    return response.getContentText();
  }
  finally { DriveApp.getFileById(doc.id).setTrashed(true); }
}

function textDate_(text) {
  const m = String(text).match(/(\d{1,2}) (\w{3})\w* (\d{4})/);
  if (!m || !MONTH_INDEX_[m[2].toLowerCase()]) return '';
  return `${m[3]}-${String(MONTH_INDEX_[m[2].toLowerCase()]).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

function toNumber_(text) { return Number(String(text).replace(/,/g, '')); }

function billDateKey_(date) { return Utilities.formatDate(date, 'Australia/Melbourne', 'yyyy-MM-dd'); }
