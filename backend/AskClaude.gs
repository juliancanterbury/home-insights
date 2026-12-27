/**
 * Ask Home Insights: Claude fallback for questions the site's own parser does not understand.
 *
 * Claude never sees any household data. It only rewrites a question into the fixed phrasing the
 * site's parser understands ("net grid import this year vs last year"); the site then works out the
 * answer itself. Each rewrite is saved in the "Ask Learned" sheet, so the same question costs
 * nothing the next time, on any device.
 *
 * Setup (Project Settings → Script properties):
 *   ANTHROPIC_API_KEY  a key from a Claude Console workspace used only for this
 *   ASK_PASSPHRASE     any phrase; the site asks for it once per browser
 *   ASK_DAILY_LIMIT    optional, Claude calls per day (default 20)
 *   ASK_MODEL          optional, default claude-opus-5-6 (claude-haiku-5-5 is cheaper)
 *
 * Spend is capped three ways: the passphrase, the daily limit, and prepaid Console credit with
 * auto-reload turned off.
 */
const ASK_SHEET = 'Ask Learned';
const ASK_HEADERS = ['question', 'answerable', 'rewrite', 'reason', 'learned', 'uses', 'model'];
const ASK_DEFAULT_MODEL = 'claude-opus-5-6';
const ASK_DEFAULT_LIMIT = 20;

const ASK_SYSTEM = [
  'You translate questions about one household\'s electricity, gas and water into the fixed phrasing that a simple rule-based question parser understands.',
  'You never see the household\'s data and never answer the question yourself.',
  '',
  'The parser understands these parts.',
  '',
  'Measures:',
  '- Costs in dollars: "electricity cost", "gas cost", "water cost", or just "cost" for all three together.',
  '- Usage: "electricity used" (kWh the house used), "gas used" (MJ), "water used" (litres).',
  '- Grid: "grid import" (kWh bought from the grid), "export" (kWh sent to the grid), "net grid import" (import minus export), "free window import" (kWh imported during the free period).',
  '- Solar and battery: "solar generated", "solar saving" (dollars), "battery discharged", "battery saving" (dollars), "free window saving" (dollars), "feed-in credit" (dollars earned for export).',
  '',
  'Periods: "today", "yesterday", "this week", "this month", "this quarter", "this year", "last week", "last month", "last quarter", "last year", "last 7 days", "last 3 months", "last 12 months", "last 2 years", "past week", "past month", "past year", "this summer", "last winter", "summer 2026" (Dec 2025 to Feb 2026), "Q1 2026", "FY2026" (Jul 2025 to Jun 2026), "March 2026", "in March", "2025", "since March 2026", "since 5 March 2026", "from 1 March 2026 to 15 April 2026", "12 March 2026". Seasons are southern hemisphere.',
  'Keep relative wording relative: write "this year", never the dates it covers. Use dates only when the question names a fixed day or event (for example Christmas), using today\'s date to pick the year.',
  '',
  'Question shapes:',
  '1. Total over one period: "<measure> <period>", for example "water used last month" or "cost this quarter".',
  '2. Compare two periods: "<measure> <period A> vs <period B>". Period B may be another period ("last year", "winter 2024"), "the previous 12 months", "same time last year" or "2 years ago". For example "net grid import this year vs last year".',
  '3. Highest or lowest: "<most expensive|cheapest|highest|lowest> <measure> <day|week|month|quarter|year|season> <period>", for example "most expensive month this year" or "highest water used day last 12 months".',
  '4. Breakdown: "<measure> by <day|week|month|quarter|season|year> <period>", for example "electricity cost by month this year".',
  '5. Before and after a change to the house: "how much has <measure> dropped since the <change>". Changes: solar, heat pump hot water, battery, split system, switching to OVO. Several together: "how much money has the battery plus the split system plus the heat pump saved". Money saved since a change: "how much money has the battery saved".',
  '',
  'Write the rewrite only from these words, numbers and month names, in lower case.',
  'If the question cannot be answered from daily cost and usage totals (for example weather, single appliances or devices, live readings, forecasts, advice, or why something happened), set answerable to false, leave rewrite empty and give a short reason addressed to the user that says what Ask cannot do and, if it helps, a question it can answer instead.',
  'When answerable is true, reason is one short sentence saying how you read the question.'
].join('\n');

const ASK_SCHEMA = {
  type: 'object',
  properties: {
    answerable: { type: 'boolean' },
    rewrite: { type: 'string' },
    reason: { type: 'string' }
  },
  required: ['answerable', 'rewrite', 'reason'],
  additionalProperties: false
};

/** Same words, ignoring case, punctuation and spacing. */
function askNormalise_(q) {
  return String(q || '').toLowerCase().replace(/[^a-z0-9$]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}
function askSheet_() { return ensureSheet_(ss_(), ASK_SHEET, ASK_HEADERS); }
function askProps_() { return PropertiesService.getScriptProperties(); }
function askCheckPass_(p) {
  const want = askProps_().getProperty('ASK_PASSPHRASE');
  if (!want) throw new Error('Ask is not set up: ASK_PASSPHRASE is missing in Script properties');
  if (String(p && p.pass || '') !== want) return false;
  return true;
}

/** action=askLearned: every saved rewrite, so the site can answer them without calling anyone. */
function askLearned_() {
  const sh = askSheet_(), out = [];
  if (sh.getLastRow() >= 2) {
    sh.getRange(2, 1, sh.getLastRow() - 1, ASK_HEADERS.length).getValues().forEach(r => {
      if (r[0]) out.push({ question: String(r[0]), answerable: r[1] === true || r[1] === 'TRUE', rewrite: String(r[2] || ''), reason: String(r[3] || '') });
    });
  }
  const props = askProps_();
  return { ok: true, shared: true, learned: out, claude: !!(props.getProperty('ANTHROPIC_API_KEY') && props.getProperty('ASK_PASSPHRASE')) };
}

function askFind_(sh, question) {
  if (sh.getLastRow() < 2) return 0;
  const col = sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues();
  for (let i = 0; i < col.length; i++) if (String(col[i][0]) === question) return i + 2;
  return 0;
}

/** action=askClaude, payload {question, pass}: a saved rewrite if there is one, else one Claude call. */
function askClaude_(p) {
  const question = askNormalise_(p && p.question);
  if (!question) return { ok: false, error: 'No question' };
  if (!askCheckPass_(p)) return { ok: false, error: 'wrong passphrase', badPass: true };
  const props = askProps_(), key = props.getProperty('ANTHROPIC_API_KEY');
  if (!key) return { ok: false, error: 'Ask is not set up: ANTHROPIC_API_KEY is missing in Script properties' };
  const sh = askSheet_();

  // Another device may already have learned it.
  const row = askFind_(sh, question);
  if (row) {
    const r = sh.getRange(row, 1, 1, ASK_HEADERS.length).getValues()[0];
    sh.getRange(row, 6).setValue((+r[5] || 0) + 1);
    return { ok: true, shared: true, learned: true, question, answerable: r[1] === true || r[1] === 'TRUE', rewrite: String(r[2] || ''), reason: String(r[3] || '') };
  }

  // Daily cap, counted before the call so a burst of requests cannot slip past it.
  const today = dateKey_(new Date()), limit = Math.max(0, +(props.getProperty('ASK_DAILY_LIMIT') || ASK_DEFAULT_LIMIT));
  const lock = LockService.getScriptLock(); lock.waitLock(10000);
  let used;
  try {
    used = +(props.getProperty('ASK_COUNT_' + today) || 0);
    if (used >= limit) return { ok: false, error: 'Daily limit reached', limited: true, limit };
    props.setProperty('ASK_COUNT_' + today, String(used + 1));
    // Tidy old counters.
    Object.keys(props.getProperties()).filter(k => k.indexOf('ASK_COUNT_') === 0 && k !== 'ASK_COUNT_' + today).forEach(k => props.deleteProperty(k));
  } finally { lock.releaseLock(); }

  const model = props.getProperty('ASK_MODEL') || ASK_DEFAULT_MODEL;
  const body = {
    model: model,
    max_tokens: 4000,
    system: ASK_SYSTEM,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: ASK_SCHEMA } },
    messages: [{ role: 'user', content: `Today's date: ${today}\nQuestion: ${question}` }]
  };
  const headers = { 'x-api-key': key, 'anthropic-version': '2026-10-21' };
  // On a policy decline the API retries on a fallback model inside the same call (Claude 5 family only).
  if (/^claude-(opus|sonnet|fable)-5/.test(model)) { body.fallbacks = 'default'; headers['anthropic-beta'] = 'server-side-fallback-2026-07-01'; }
  const res = UrlFetchApp.fetch('https://api.anthropic.com/v1/messages', {
    method: 'post', contentType: 'application/json', headers: headers, payload: JSON.stringify(body), muteHttpExceptions: true
  });
  const code = res.getResponseCode(), text = res.getContentText();
  if (code !== 200) {
    let msg = text; try { msg = JSON.parse(text).error.message; } catch (e) {}
    console.warn('Ask Claude HTTP ' + code + ': ' + msg);
    return { ok: false, error: /credit/i.test(msg) ? 'Claude credit has run out' : 'Claude could not be reached (' + code + ')' };
  }
  const msg = JSON.parse(text);
  if (msg.stop_reason === 'refusal') return { ok: true, shared: true, question, answerable: false, rewrite: '', reason: 'Ask can only answer questions about the household\'s energy, gas and water use and costs.' };
  if (msg.stop_reason !== 'end_turn') return { ok: false, error: 'Claude gave no usable answer (' + msg.stop_reason + ')' };
  const block = (msg.content || []).filter(b => b.type === 'text').pop();
  let out;
  try { out = JSON.parse(block.text); } catch (e) { return { ok: false, error: 'Claude gave no usable answer' }; }
  const rewrite = askNormalise_(out.rewrite), answerable = !!out.answerable && !!rewrite, reason = String(out.reason || '').slice(0, 400);
  sh.appendRow([question, answerable, rewrite, reason, today, 1, model]);
  return { ok: true, shared: true, question, answerable, rewrite, reason, usedToday: used + 1, limit };
}

/** action=askForget, payload {question, pass}: removes a saved rewrite that turned out wrong. */
function askForget_(p) {
  const question = askNormalise_(p && p.question);
  if (!askCheckPass_(p)) return { ok: false, error: 'wrong passphrase', badPass: true };
  const sh = askSheet_(), row = askFind_(sh, question);
  if (row) sh.deleteRow(row);
  return { ok: true, shared: true, forgotten: !!row };
}
