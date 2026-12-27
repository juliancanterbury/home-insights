(() => {
  'use strict';
  /**
   * Ask Home Insights: answers questions about cost and usage from the data already on the site.
   * Everything is worked out per day (one value per day for each measure), then summed, compared,
   * ranked or grouped. Days without data are counted and reported, never treated as zero.
   */
  const { cfg, $, money, dayKey, recordFor, upsertDaily, electricityCost } = window.HomeInsights;

  // ---------- Dates ----------
  const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const MONTH_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  const monthIndex = text => MONTHS.findIndex(m => m.startsWith(text.slice(0, 3)));
  const keyOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const noon = key => new Date(`${key}T12:00:00`);
  const shift = (key, days) => { const d = noon(key); d.setDate(d.getDate() + days); return keyOf(d); };
  const shiftMonths = (key, months) => { const d = noon(key), day = d.getDate(); d.setDate(1); d.setMonth(d.getMonth() + months); d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); return keyOf(d); };
  const monthEnd = (y, m) => keyOf(new Date(y, m + 1, 0));
  const daysBetween = (a, b) => Math.round((noon(b) - noon(a)) / 86400000) + 1;
  const pretty = key => noon(key).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const monthLabel = key => noon(key).toLocaleDateString('en-AU', { month: 'short', year: 'numeric' });
  const esc = v => String(v).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  const span = (start, end, label) => ({ start, end, label });

  // Southern hemisphere seasons: summer Dec–Feb (named by the year it ends in, e.g. "summer 2026" = Dec 2025–Feb 2026).
  const SEASONS = { summer: [11, 2], autumn: [2, 3], fall: [2, 3], winter: [5, 3], spring: [8, 3] };
  function season(name, year) {
    const [startMonth, length] = SEASONS[name], startYear = name === 'summer' ? year - 1 : year;
    const start = keyOf(new Date(startYear, startMonth, 1)), endD = new Date(startYear, startMonth + length, 0);
    return span(start, keyOf(endD), `${cap(name === 'fall' ? 'autumn' : name)} ${name === 'summer' ? `${startYear}–${String(year).slice(2)}` : year}`);
  }

  /**
   * Finds one period in a piece of text. Relative periods end yesterday, the last complete day
   * (today has no metered water and only part of a day's electricity).
   */
  function parsePeriod(text, today = dayKey()) {
    const q = ` ${text.toLowerCase()} `, yesterday = shift(today, -1), now = noon(today), year = now.getFullYear();
    let m;
    if (/\btoday\b/.test(q)) return span(today, today, 'Today (so far)');
    if (/\byesterday\b/.test(q)) return span(yesterday, yesterday, 'Yesterday');
    if ((m = q.match(new RegExp(`\\bfrom\\s+(\\d{1,2})\\s+${MONTH_RE}\\s+(\\d{4})\\s+(?:to|until|-|–)\\s+(\\d{1,2})\\s+${MONTH_RE}\\s+(\\d{4})`)))) {
      const a = keyOf(new Date(+m[3], monthIndex(m[2]), +m[1])), b = keyOf(new Date(+m[6], monthIndex(m[5]), +m[4]));
      return span(a, b, `${pretty(a)} to ${pretty(b)}`);
    }
    if ((m = q.match(new RegExp(`\\bsince\\s+(?:(\\d{1,2})\\s+)?${MONTH_RE}\\s+(\\d{4})`)))) {
      const a = keyOf(new Date(+m[3], monthIndex(m[2]), m[1] ? +m[1] : 1));
      return span(a, yesterday, `Since ${pretty(a)}`);
    }
    if ((m = q.match(/\b(?:last|past|previous|prior|preceding)\s+(\d{1,3})\s+(day|week|fortnight|month|year)s?\b/))) {
      const n = +m[1], unit = m[2];
      const start = unit === 'month' ? shift(shiftMonths(yesterday, -n), 1) : unit === 'year' ? shift(shiftMonths(yesterday, -12 * n), 1)
        : shift(yesterday, -(n * ({ day: 1, week: 7, fortnight: 14 })[unit]) + 1);
      return span(start, yesterday, `Last ${n} ${unit}${n === 1 ? '' : 's'}`);
    }
    if (/\b(?:over|during|in|for|across) the (?:whole |full |past |last )?year\b(?!\s+(?:before|ago|earlier))|\bthis past year\b/.test(q) && !/\b20\d{2}\b/.test(q)) return span(shift(shiftMonths(yesterday, -12), 1), yesterday, 'Last 12 months');
    if ((m = q.match(/\bpast\s+(week|fortnight|month|year)\b|\b(?:last|past)\s+(fortnight)\b/))) {
      const unit = m[1] || m[2];
      const start = unit === 'month' ? shift(shiftMonths(yesterday, -1), 1) : unit === 'year' ? shift(shiftMonths(yesterday, -12), 1) : shift(yesterday, -({ week: 7, fortnight: 14 })[unit] + 1);
      return span(start, yesterday, `Past ${unit}`);
    }
    if ((m = q.match(/\b(this|last|previous)\s+(summer|autumn|fall|winter|spring)\b/))) {
      const name = m[2], [startMonth] = SEASONS[name];
      // "this winter" = the most recent winter that has started; "last winter" = the one before.
      let y = name === 'summer' ? (now.getMonth() >= 11 ? year + 1 : year) : year;
      if (name !== 'summer' && now.getMonth() < startMonth) y -= 1;
      if (m[1] !== 'this') y -= 1;
      const s = season(name, y);
      return s.end > yesterday ? span(s.start, yesterday, `${s.label} (so far)`) : s;
    }
    if ((m = q.match(/\b(summer|autumn|fall|winter|spring)\s+(\d{4})\b/))) return season(m[1], +m[2]);
    if ((m = q.match(/\b(this|last|previous)\s+(week|month|quarter|year)\b/))) {
      const [, which, unit] = m, back = which !== 'this';
      let start, end;
      if (unit === 'week') {
        const monday = shift(today, -((now.getDay() + 6) % 7));
        start = back ? shift(monday, -7) : monday; end = back ? shift(monday, -1) : yesterday;
      } else if (unit === 'month') {
        start = keyOf(new Date(year, now.getMonth() - (back ? 1 : 0), 1)); end = back ? monthEnd(year, now.getMonth() - 1) : yesterday;
      } else if (unit === 'quarter') {
        const q0 = Math.floor(now.getMonth() / 3) * 3 - (back ? 3 : 0);
        start = keyOf(new Date(year, q0, 1)); end = back ? monthEnd(year, q0 + 2) : yesterday;
      } else {
        const y = year - (back ? 1 : 0); start = `${y}-01-01`; end = back ? `${y}-12-31` : yesterday;
      }
      if (end < start) return { error: `There isn't a complete day in this ${unit} yet.` };
      return span(start, end, `${which === 'this' ? 'This' : 'Last'} ${unit}`);
    }
    if ((m = q.match(/\bq([1-4])\s*(\d{4})\b/))) {
      const q0 = (+m[1] - 1) * 3, y = +m[2];
      return span(keyOf(new Date(y, q0, 1)), monthEnd(y, q0 + 2), `Q${m[1]} ${y}`);
    }
    if ((m = q.match(/\b(?:fy|financial year)\s*(\d{4})(?:[-–\/](\d{2,4}))?/))) {
      const y = m[2] ? +m[1] : +m[1] - 1; // "FY2026" = Jul 2025–Jun 2026; "FY 2025-26" = the same
      return span(`${y}-07-01`, `${y + 1}-06-30`, `Financial year ${y}–${String(y + 1).slice(2)}`);
    }
    if ((m = q.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+${MONTH_RE}\\s+(\\d{4})\\b`)))) {
      const d = keyOf(new Date(+m[3], monthIndex(m[2]), +m[1]));
      return span(d, d, pretty(d));
    }
    if ((m = q.match(new RegExp(`\\b${MONTH_RE}\\s+(\\d{4})\\b`)))) {
      const mi = monthIndex(m[1]), y = +m[2];
      return span(keyOf(new Date(y, mi, 1)), monthEnd(y, mi), `${cap(MONTHS[mi])} ${y}`);
    }
    if ((m = q.match(new RegExp(`\\b(?:in|for|during)\\s+${MONTH_RE}\\b`)))) {
      const mi = monthIndex(m[1]), y = mi > now.getMonth() || (mi === now.getMonth() && false) ? year - 1 : year;
      const end = monthEnd(y, mi) > yesterday ? yesterday : monthEnd(y, mi);
      return span(keyOf(new Date(y, mi, 1)), end, `${cap(MONTHS[mi])} ${y}${end === yesterday ? ' (so far)' : ''}`);
    }
    if (q.includes('this time last year')) { const d = keyOf(new Date(year - 1, now.getMonth(), now.getDate())); return span(d, d, pretty(d)); }
    if ((m = q.match(/\b(20\d{2})\b/))) return span(`${m[1]}-01-01`, `${m[1]}-12-31`, m[1]);
    return null;
  }

  // ---------- Measures: one value per day ----------
  const water = () => window.HomeInsightsWaterMeter, gas = () => window.HomeInsightsGasV2;
  const num = v => (v === null || v === undefined || v === '' || !Number.isFinite(+v) ? null : +v);
  const sum = (...vals) => vals.some(v => v === null) ? null : vals.reduce((a, b) => a + b, 0);

  function waterCost(date, row) {
    if (date !== dayKey()) { const m = water()?.costForDate(date); if (m) return m.cost; }
    return row ? num(row.waterTotal ?? row.waterCost) : null;
  }
  function waterLitres(date, row) {
    const day = (window.HomeInsightsWaterDaily?.days || []).find(d => d.date === date);
    return day ? day.litres : row ? num(row.waterLitres) : null;
  }
  const selfSolar = row => {
    const direct = sum(num(row?.solarHouse), num(row?.solarBattery));
    if (direct !== null) return direct;
    const s = num(row?.solarKwh), e = num(row?.exportKwh);
    return s === null || e === null ? null : Math.max(0, s - e);
  };

  /** Every measure Ask knows: label, unit, how to get one day's value, and how to format it. */
  const MEASURES = {
    electricity: { label: 'Electricity', unit: '$', day: (d, r) => num(electricityCost(d, r).value) },
    gas: { label: 'Gas', unit: '$', day: (d, r) => num(gas()?.dailyCostFor(d)) ?? (r ? num(r.gasTotal ?? r.gasCost) : null) },
    water: { label: 'Water', unit: '$', day: waterCost },
    loadKwh: { label: 'Electricity used', unit: 'kWh', day: (d, r) => num(r?.loadKwh) },
    importKwh: { label: 'Grid import', unit: 'kWh', day: (d, r) => num(r?.importKwh) },
    freeImportKwh: { label: 'Free-window import', unit: 'kWh', day: (d, r) => num(r?.freeImportKwh) },
    exportKwh: { label: 'Exported to grid', unit: 'kWh', day: (d, r) => num(r?.exportKwh) },
    netImportKwh: { label: 'Net grid import', unit: 'kWh', note: 'grid import minus export; below zero means more was exported',
      day: (d, r) => { const i = num(r?.importKwh), e = num(r?.exportKwh); return i === null || e === null ? null : i - e; } },
    solarKwh: { label: 'Solar generated', unit: 'kWh', day: (d, r) => num(r?.solarKwh) },
    batteryKwh: { label: 'Battery discharged', unit: 'kWh', day: (d, r) => num(r?.batteryDischargeKwh) },
    gasMJ: { label: 'Gas used', unit: 'MJ', day: (d, r) => num(gas()?.dailyMjFor(d)) ?? num(r?.gasMJ) },
    waterLitres: { label: 'Water used', unit: 'L', day: waterLitres },
    feedIn: { label: 'Feed-in credit', unit: '$', day: (d, r) => { const e = num(r?.exportKwh); return e === null ? null : e * cfg.feedInRate; } },
    solarSaving: { label: 'Solar saving', unit: '$', note: 'solar used at home × import price, plus feed-in credit',
      day: (d, r) => { const s = selfSolar(r), e = num(r?.exportKwh); return s === null || e === null ? null : s * cfg.importRate + e * cfg.feedInRate; } },
    freeSaving: { label: 'Free-window saving', unit: '$', note: 'free-window imports × normal import price',
      day: (d, r) => { const f = num(r?.freeImportKwh); return f === null ? null : f * cfg.importRate; } },
    batterySaving: { label: 'Battery saving', unit: '$', note: 'battery energy used × import price (upper estimate)',
      day: (d, r) => { const b = num(r?.batteryHouse) ?? num(r?.batteryDischargeKwh); return b === null ? null : b * cfg.importRate; } }
  };
  const fmt = (key, v) => {
    if (v === null || v === undefined) return 'no data';
    const u = MEASURES[key]?.unit || '$';
    if (u === '$') return money(v);
    const digits = u === 'kWh' && Math.abs(v) < 100 ? 1 : 0;
    return `${v.toLocaleString('en-AU', { maximumFractionDigits: digits, minimumFractionDigits: digits })} ${u}`;
  };

  /** Which measures a question is about. Cost of all three services unless it names something else. */
  function measuresFor(q) {
    const has = re => re.test(q), out = [];
    const usage = has(/\b(use|used|usage|consum\w*|how many|how much (?:water|gas|electricity|power|energy) did)\b|\bkwh\b|\blitres?\b|\bmj\b/) && !has(/\bcost|spend|spent|pay|paid|bill|\$/);
    if (has(/\bsolar\b/) && has(/sav|worth|benefit|value/)) out.push('solarSaving');
    else if (has(/\bsolar\b/)) out.push('solarKwh');
    if (has(/\bbattery\b/) && has(/sav|worth|benefit|value/)) out.push('batterySaving'); else if (has(/\bbattery\b/)) out.push('batteryKwh');
    if (has(/\bfree\b/) && has(/sav|worth|value/)) out.push('freeSaving'); else if (has(/\bfree\b/)) out.push('freeImportKwh');
    if (has(/feed[- ]?in|\bearn|\bcredit/)) out.push('feedIn'); else if (has(/\bexport|fed back|send back|sent to the grid/)) out.push('exportKwh');
    if (has(/\bnet\b/) && has(/\bimport|\bgrid\b|\bexport/)) return ['netImportKwh', 'importKwh', 'exportKwh'];
    if (has(/\bimport|from the grid|grid power|bought/)) out.push('importKwh');
    if (out.length) return out;
    const named = [['electricity', /electric|power|\bkwh\b/], ['gas', /\bgas\b|\bmj\b/], ['water', /\bwater\b|\blitres?\b/]].filter(([, re]) => has(re)).map(([k]) => k);
    const services = named.length ? named : ['electricity', 'gas', 'water'];
    return usage ? services.map(s => ({ electricity: 'loadKwh', gas: 'gasMJ', water: 'waterLitres' })[s]) : services;
  }
  const isCost = key => MEASURES[key].unit === '$' && ['electricity', 'gas', 'water'].includes(key);

  // ---------- Data ----------
  const loaded = new Set();
  async function ensureRange(start, end) {
    const k = `${start}|${end}`; if (loaded.has(k)) return;
    try {
      const json = await window.HomeInsightsApi.request(cfg.sharedApi, { action: 'range', start, end });
      if (json?.ok) (json.days || json.rows || []).forEach(upsertDaily);
      loaded.add(k);
    } catch (error) { console.warn('Ask range:', error); }
  }
  function datesIn(p) { const out = []; for (let d = p.start; d <= p.end; d = shift(d, 1)) out.push(d); return out; }
  /** Total of each measure over a period, with how many days had data. */
  function totals(p, keys) {
    const dates = datesIn(p);
    return keys.map(key => {
      let value = 0, have = 0, best = null, worst = null;
      dates.forEach(date => {
        const v = MEASURES[key].day(date, recordFor(date));
        if (v === null) return;
        value += v; have++;
        if (!best || v > best.v) best = { date, v };
        if (!worst || v < worst.v) worst = { date, v };
      });
      return { key, value: have ? value : null, have, days: dates.length, best, worst };
    });
  }
  const combined = list => {
    const costs = list.filter(t => isCost(t.key));
    return costs.length > 1 && costs.length === list.length ? costs.reduce((s, t) => s + (t.value || 0), 0) : null;
  };

  // ---------- Grouping (breakdowns and rankings) ----------
  const UNIT_RE = /\b(day|daily|week|weekly|month|monthly|quarter|quarterly|year|yearly|annual|annually|season|seasonal)s?\b/;
  const unitOf = w => ({ daily: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year', annual: 'year', annually: 'year', seasonal: 'season' })[w] || w;
  function groupKey(date, unit) {
    const d = noon(date), y = d.getFullYear(), mth = d.getMonth();
    if (unit === 'day') return [date, pretty(date)];
    if (unit === 'week') { const monday = shift(date, -((d.getDay() + 6) % 7)); return [monday, `Week of ${pretty(monday)}`]; }
    if (unit === 'month') return [`${y}-${String(mth + 1).padStart(2, '0')}`, monthLabel(date)];
    if (unit === 'quarter') { const q = Math.floor(mth / 3) + 1; return [`${y}-Q${q}`, `Q${q} ${y}`]; }
    if (unit === 'season') {
      const name = mth === 11 || mth < 2 ? 'summer' : mth < 5 ? 'autumn' : mth < 8 ? 'winter' : 'spring', sy = name === 'summer' && mth === 11 ? y + 1 : y;
      const s = season(name, sy); return [s.start, s.label];
    }
    return [String(y), String(y)];
  }
  function grouped(p, key, unit) {
    const groups = new Map();
    datesIn(p).forEach(date => {
      const [k, label] = groupKey(date, unit);
      // A group cut off by the start or end of the period is marked partial (e.g. a week that began last year).
      if (!groups.has(k)) groups.set(k, { k, label, value: 0, have: 0, days: 0, partial: groupKey(shift(date, -1), unit)[0] === k });
      if (date === p.end && groupKey(shift(date, 1), unit)[0] === k) groups.get(k).partial = true;
      const g = groups.get(k), v = MEASURES[key].day(date, recordFor(date));
      g.days++; if (v !== null) { g.value += v; g.have++; }
    });
    return [...groups.values()];
  }

  // ---------- Answers ----------
  const coverage = t => t.have === t.days ? '' : t.have === 0 ? '' : ` <small>(${t.days - t.have} day${t.days - t.have === 1 ? '' : 's'} missing)</small>`;
  const rangeText = p => p.start === p.end ? pretty(p.start) : `${pretty(p.start)} – ${pretty(p.end)} (${daysBetween(p.start, p.end)} days)`;
  const meterStart = () => (window.HomeInsightsWaterDaily?.days || [])[0]?.date || '9999';
  const notesFor = (keys, from = '0000') => {
    const notes = keys.map(k => MEASURES[k].note).filter(Boolean);
    if (keys.includes('gas') || keys.includes('gasMJ')) notes.push('gas is averaged between meter readings');
    if ((keys.includes('water') || keys.includes('waterLitres')) && from < meterStart()) notes.push('water before the digital meter is a bill average');
    return [...new Set(notes)];
  };
  const pct = (a, b) => (b ? (a / b - 1) * 100 : null);
  const changeText = (a, b, key) => {
    if (a === null || b === null) return '';
    const diff = a - b, p = b > 0 && a >= 0 ? pct(a, b) : null, up = diff >= 0;
    return `${up ? '▲' : '▼'} ${fmt(key, Math.abs(diff)).replace(/^\$/, '$')}${p === null ? '' : ` (${up ? '+' : '−'}${Math.abs(p).toFixed(1)}%)`}`;
  };

  function answerTotals(p, keys) {
    const list = totals(p, keys);
    if (!list.some(t => t.have)) return `<strong>No data for ${esc(p.label || rangeText(p))}</strong><br>There are no records for those days yet.`;
    const days = daysBetween(p.start, p.end), all = combined(list);
    const lines = list.map(t => `<div><b>${MEASURES[t.key].label}</b> ${fmt(t.key, t.value)}${coverage(t)}${days > 1 && t.have ? ` <small>· ${fmt(t.key, t.value / t.have)}/day</small>` : ''}</div>`).join('');
    const total = all === null ? '' : `<br><strong>Total ${money(all)}</strong>${days > 1 ? ` <small>· about ${money(all / days)} a day</small>` : ''}`;
    const notes = notesFor(keys, p.start);
    return `<strong>${esc(p.label ? `${p.label} · ` : '')}${rangeText(p)}</strong>${lines}${total}${notes.length ? `<br><small>${notes.join(' · ')}</small>` : ''}`;
  }

  function answerCompare(a, b, keys, moneyQ = false) {
    const ta = totals(a, keys), tb = totals(b, keys);
    if (!ta.some(t => t.have) && !tb.some(t => t.have)) return '<strong>No data for either period.</strong>';
    // Totals are shown. When the periods differ in length or one has missing days, the change is
    // worked out per day so it stays like-for-like, and the per-day figures are shown under each total.
    const perDay = daysBetween(a.start, a.end) !== daysBetween(b.start, b.end) || ta.some((t, i) => t.have !== tb[i].have);
    const cell = (key, total, daily, cov) => `<td>${fmt(key, total)}${cov}${perDay && daily !== null ? `<small>${fmt(key, daily)}/day</small>` : ''}</td>`;
    const daily = t => (t.have ? t.value / t.have : null);
    let rows = ta.map((t, i) => {
      const u = tb[i], key = t.key;
      const change = perDay ? changeText(daily(t), daily(u), key) : changeText(t.value, u.value, key);
      return `<tr><td>${MEASURES[key].label}</td>${cell(key, t.value, daily(t), coverage(t))}${cell(key, u.value, daily(u), coverage(u))}<td>${change}${perDay && change ? '<small>per day</small>' : ''}</td></tr>`;
    }).join('');
    const ca = combined(ta), cb = combined(tb);
    if (ca !== null && cb !== null) {
      const sumDaily = list => list.reduce((x, t) => x + (daily(t) || 0), 0), fa = sumDaily(ta), fb = sumDaily(tb);
      const change = perDay ? changeText(fa, fb, 'electricity') : changeText(ca, cb, 'electricity');
      rows += `<tr class="ask-total">${'<td>Total</td>'}${cell('electricity', ca, fa, '')}${cell('electricity', cb, fb, '')}<td>${change}${perDay && change ? '<small>per day</small>' : ''}</td></tr>`;
    }
    const notes = notesFor(keys, a.start < b.start ? a.start : b.start);
    if (perDay) notes.unshift('change is per day, because the periods differ in length or have missing days');
    // "in the last 12 months compared with the same 12 months, 2 years earlier" / "in 2026 compared with 2024"
    const name = (p, pre = '') => { const l = p.label.replace(/\s*\(so far\)/, ''); const lower = /^(Last|Previous|Same|This|Past)\b/.test(l) ? `the ${l.charAt(0).toLowerCase()}${l.slice(1)}` : l; return esc(pre ? `${pre} ${lower}` : lower); };
    let headline = '';
    if (moneyQ && ca !== null && cb !== null) {
      // With missing days, the gap is worked out per day and scaled to the period, like the Change column.
      const daily = list => list.reduce((x, t) => x + (t.have ? t.value / t.have : 0), 0), days = daysBetween(a.start, a.end);
      const base = perDay ? daily(tb) * days : cb, diff = perDay ? (daily(tb) - daily(ta)) * days : cb - ca, sameish = Math.abs(diff) < 0.5;
      headline = `<div class="ask-sub" style="font-size:1.05rem;color:inherit"><b>${sameish ? 'About the same' : diff > 0 ? `Saved ${money(diff)}` : `Spent ${money(-diff)} more`}</b>${sameish ? '' : ` (${Math.abs(diff / base * 100).toFixed(0)}%)`} ${name(a, 'in')} compared with ${name(b)}${perDay ? ', allowing for missing days' : ''}.</div>`;
    }
    return `<strong>${esc(a.label)} vs ${esc(b.label)}</strong>${headline}<div class="ask-sub">${rangeText(a)}<br>vs ${rangeText(b)}</div>
      <table class="ask-table"><thead><tr><th></th><th>${esc(a.label)}</th><th>${esc(b.label)}</th><th>Change</th></tr></thead><tbody>${rows}</tbody></table>
      ${notes.length ? `<small>${notes.join(' · ')}</small>` : ''}`;
  }


  function answerBreakdown(p, keys, unit) {
    const groups = keys.map(key => grouped(p, key, unit));
    const labels = groups[0].map(g => g.label);
    if (labels.length > 400) return 'That would be a very long table. Try a longer step, for example “by month”.';
    const showTotal = keys.length > 1 && keys.every(isCost);
    const rows = labels.map((label, i) => {
      const cells = groups.map((g, j) => `<td>${g[i].have ? fmt(keys[j], g[i].value) : '—'}${g[i].have && (g[i].have < g[i].days || g[i].partial) ? '<small>part</small>' : ''}</td>`).join('');
      const total = showTotal ? `<td><b>${money(groups.reduce((s, g) => s + (g[i].have ? g[i].value : 0), 0))}</b></td>` : '';
      return `<tr><td>${esc(label)}</td>${cells}${total}</tr>`;
    }).join('');
    const notes = notesFor(keys, p.start);
    notes.unshift('“part” means only some days of that period are included or have data');
    return `<strong>${esc(cap(MEASURES[keys[0]].unit === '$' && keys.length > 1 ? 'Cost' : keys.map(k => MEASURES[k].label).join(', ')))} by ${unit} · ${rangeText(p)}</strong>
      <div class="ask-table-wrap"><table class="ask-table"><thead><tr><th>${cap(unit)}</th>${keys.map(k => `<th>${MEASURES[k].label}</th>`).join('')}${showTotal ? '<th>Total</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>
      <small>${notes.join(' · ')}</small>`;
  }

  function answerRank(p, keys, unit, highest) {
    // Rank by the combined cost when several services are asked about, else by the one measure.
    const key = keys.length === 1 ? keys[0] : null;
    let groups;
    if (key) groups = grouped(p, key, unit);
    else {
      const each = keys.map(k => grouped(p, k, unit));
      groups = each[0].map((g, i) => ({ ...g, partial: g.partial, value: each.reduce((s, e) => s + (e[i].have ? e[i].value : 0), 0), have: Math.min(...each.map(e => e[i].have)) }));
    }
    // Only compare complete periods, so a half-recorded month does not look cheap.
    const complete = groups.filter(g => g.have === g.days && g.have > 0 && !g.partial);
    const pool = complete.length >= 2 ? complete : groups.filter(g => g.have > 0);
    if (!pool.length) return `<strong>No data for ${esc(p.label || rangeText(p))}.</strong>`;
    pool.sort((x, y) => (highest ? y.value - x.value : x.value - y.value));
    const f = v => (key ? fmt(key, v) : money(v)), what = key ? `${MEASURES[key].label.toLowerCase()}${isCost(key) ? ' cost' : ''}` : 'total cost';
    const top = pool.slice(0, 5).map((g, i) => `<tr><td>${i + 1}</td><td>${esc(g.label)}</td><td>${f(g.value)}</td></tr>`).join('');
    const avg = pool.reduce((s, g) => s + g.value, 0) / pool.length;
    return `<strong>${highest ? 'Highest' : 'Lowest'} ${what} by ${unit} · ${rangeText(p)}</strong>
      <div class="ask-sub">${esc(pool[0].label)}: <b>${f(pool[0].value)}</b>, against an average of ${f(avg)} across ${pool.length} ${unit}s${complete.length >= 2 && complete.length < groups.length ? ' (complete ones only)' : ''}.</div>
      <table class="ask-table"><tbody>${top}</tbody></table>${notesFor(keys, p.start).length ? `<small>${notesFor(keys, p.start).join(' · ')}</small>` : ''}`;
  }

  // ---------- Understanding the question ----------
  // ---------- House milestones ----------
  // Words that name each milestone in cfg.milestones. "heat pump" alone means the hot water unit
  // (the Cockpit calls it that); the split system is "split", "air con" or "reverse cycle".
  const MILESTONE_WORDS = {
    solar: /\bsolar (?:panels? )?(?:install|went in|was put in|fitted)|\b(?:install\w*|got|getting|added|adding|put in)\s+(?:the\s+)?solar\b/,
    hws: /heat ?pump|hot water|\bhws\b|rinnai/,
    battery: /\bbattery|\bbatteries|sigenergy/,
    split: /\bsplit\b|air ?con|reverse cycle|mitsubishi/,
    ovo: /\bovo\b/
  };
  const MILESTONE_NAMES = { solar: 'solar', hws: 'heat pump hot water', battery: 'the battery', split: 'the split system', ovo: 'switching to OVO' };
  const milestones = () => (cfg.milestones || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
  function milestonesIn(q) {
    if (!/\b(since|after|before|install|installing|installed|went in|got|put in|switch|switched|changed?|reduc|saved?|saving|drop|difference|impact|effect)/.test(q)) return [];
    return milestones().filter(m => MILESTONE_WORDS[m.id] && MILESTONE_WORDS[m.id].test(q) && !(m.id === 'solar' && /\bsolar\s+(?:sav|generat)/.test(q)));
  }
  /** The same calendar day, moved back whole years until it falls before the milestone. */
  const yearsBefore = (date, milestone) => { let d = date, n = 0; while (d >= milestone) { d = shiftMonths(d, -12); n++; } return d; };

  function answerMilestones(found, q) {
    const yesterday = shift(dayKey(), -1);
    // The milestone's own words ("battery", "solar") name the change, not what to measure.
    let keys = measuresFor(Object.values(MILESTONE_WORDS).reduce((text, re) => text.replace(new RegExp(re.source, 'g'), ' '), q));
    // "How much money has X plus Y saved": costs only, water only if asked, and one combined total.
    const moneyQ = /\bmoney|\bsav(?:e|ed|ing|ings)\b|\$|\bcost|\bspend|\bspent|\bcheaper|\bworth|\bpaid\b/.test(q);
    const combinedQ = found.length > 1 && (moneyQ || /\bplus\b|\band\b|\btogether|\bcombined|\ball\b|\btotal/.test(q));
    if (moneyQ && keys.every(isCost)) keys = keys.filter(k => k !== 'water' || /\bwater\b/.test(q));
    // A question about one service shows its use as well as its cost.
    if (!(moneyQ && keys.every(isCost))) keys = keys.flatMap(k => ({ gas: ['gasMJ', 'gas'], electricity: ['importKwh', 'electricity'], water: ['waterLitres', 'water'] })[k] || [k]);
    const all = milestones(), segments = found.map(m => {
      const next = found.length > 1 ? all.find(x => found.includes(x) && x.date > m.date) : null;
      // Combined: every period is measured against the years before the first change, so the
      // periods add up without counting an earlier change's saving twice.
      return { m, start: m.date, end: next ? shift(next.date, -1) : yesterday, until: next, baseFrom: combinedQ ? found[0].date : m.date, results: {} };
    });
    const everyDay = () => true;
    const html = segments.map(seg => {
      if (seg.start > yesterday) return `<div class="ask-sub">${esc(seg.m.label)} on ${pretty(seg.m.date)}: no complete days since.</div>`;
      // Each day after is paired with the same calendar day before the milestone, so seasons cancel out.
      const compare = (key, label, keep = everyDay) => {
        let after = 0, before = 0, n = 0;
        let years = 0;
        datesIn(seg).filter(keep).forEach(date => {
          // Baseline: the same date in each of the (up to) 3 years before the change, averaged, so
          // one unusually mild or cold year does not decide the answer.
          const first = yearsBefore(date, seg.baseFrom), bases = [first, shiftMonths(first, -12), shiftMonths(first, -24)]
            .map(d => MEASURES[key].day(d, recordFor(d))).filter(v => v !== null);
          const a = MEASURES[key].day(date, recordFor(date));
          if (a === null || !bases.length) return;
          after += a; before += bases.reduce((x, y) => x + y, 0) / bases.length; n++; years = Math.max(years, bases.length);
        });
        seg.years = Math.max(seg.years || 0, years);
        if (keep === everyDay) seg.results[key] = { before, after, n };
        if (!n) return `<tr><td>${label}</td><td colspan="3">no data to compare</td></tr>`;
        return `<tr><td>${label}</td><td>${fmt(key, before / n)}<small>a day</small></td><td>${fmt(key, after / n)}<small>a day</small></td><td>${changeText(after / n, before / n, key)}<small>${MEASURES[key].unit === '$' ? `${after <= before ? 'saved' : 'extra'} ${money(Math.abs(before - after))} over ${n} days` : `${n} days compared`}</small></td></tr>`;
      };
      const summer = date => [11, 0, 1, 2].includes(noon(date).getMonth());
      const rows = keys.map(key => compare(key, MEASURES[key].label)).join('')
        // In summer there is almost no heating, so gas is hot water and cooking: that shows the hot water unit.
        + (keys.includes('gasMJ') && datesIn(seg).filter(summer).length >= 60 ? compare('gasMJ', 'Gas used, Dec–Mar only<small>no heating: mostly hot water and cooking</small>', summer) : '');
      const unrelated = seg.m.id === 'battery' || seg.m.id === 'solar' || seg.m.id === 'ovo';
      const note = unrelated && keys.some(k => k === 'gas' || k === 'gasMJ') ? `<small>${cap(MILESTONE_NAMES[seg.m.id])} doesn't change gas use, so the gas change here comes from something else (weather, the hot water unit or the split system).</small>` : '';
      return `<p class="eyebrow" style="margin:1rem 0 .2rem">${esc(seg.m.label)} · ${pretty(seg.m.date)}</p>
        <div class="ask-sub">${rangeText(seg)}${seg.until ? ` (until ${esc(seg.until.label.toLowerCase())})` : ''}, against the same days in the ${seg.years > 1 ? `${seg.years} years` : 'year'} before ${seg.baseFrom === seg.m.date ? 'it' : esc(MILESTONE_NAMES[found[0].id])}</div>
        <table class="ask-table"><thead><tr><th></th><th>Before</th><th>After</th><th>Change</th></tr></thead><tbody>${rows}</tbody></table>${note}`;
    }).join('');
    let total = '';
    if (combinedQ) {
      const costKeys = keys.filter(isCost), sumKey = k => segments.reduce((x, seg) => x + (seg.results[k] ? seg.results[k].before - seg.results[k].after : 0), 0);
      const saved = costKeys.reduce((x, k) => x + sumKey(k), 0);
      if (costKeys.length) total = `<div class="ask-sub" style="font-size:1.05rem;color:inherit;margin-top:.6rem"><b>${saved >= 0 ? 'Saved about' : 'Cost about'} ${money(Math.abs(saved))}</b> since ${pretty(found[0].date)}, against the same days before ${esc(MILESTONE_NAMES[found[0].id])}${costKeys.length > 1 ? `: ${costKeys.map(k => `${MEASURES[k].label.toLowerCase()} ${sumKey(k) >= 0 ? '' : '−'}${money(Math.abs(sumKey(k)))}`).join(', ')}` : ''}.</div>`;
    }
    const notes = notesFor(keys, '0000');
    if (moneyQ) notes.unshift('both sides are priced at today\'s tariffs, so this is the saving from using less, not from price changes');
    notes.unshift('each day is compared with the same date in the years before the change, so seasons cancel out; weather still differs from year to year');
    if (keys.some(k => k === 'gas' || k === 'gasMJ')) notes.push('gas before 28 May 2026 is from bills, averaged over each two-month bill');
    return `<strong>Before and after ${found.map(m => MILESTONE_NAMES[m.id] || m.label).join(', then ')}</strong>${total}${html}<small>${notes.join(' · ')}</small>`;
  }

  const HELP = `Try for example: “last 12 months vs the previous 12 months”, “most expensive month this year”,
    “cost by month in 2025”, “how much solar did I generate last month”, “how much did solar save me this year”,
    “water used this winter vs last winter”, “feed-in credit since March 2026”, “gas by quarter” or “how much has gas dropped since the split system”.`;

  /**
   * Every word Ask's rules use, plus ordinary filler. A question with any other word is one the
   * rules may misread (they would skip the word), so it goes to Claude instead of being guessed.
   */
  const KNOWN = new Set((`
    a an the of in on at to for from by with and or so as is was were are be been being it its this that these those there
    what whats which how much many did do does done has have had having get gets got we i my our us me you your can could would show tell give list let please
    total totals overall altogether all whole full each every per between during across over within around about roughly
    compare compared comparison comparing vs versus against than more less same different difference change changed changes
    average avg mean typical up down far just only also again then now
    today yesterday last past previous prior preceding this next ago earlier before after since until till through
    day days daily week weeks weekly fortnight fortnights month months monthly quarter quarters quarterly year years yearly annual annually
    season seasons seasonal summer summers autumn autumns fall winter winters spring springs time period periods so
    january february march april may june july august september october november december
    jan feb mar apr jun jul aug sep sept oct nov dec fy financial q st nd rd th
    one two three four five six seven eight nine ten twelve
    electricity electric power energy gas water solar battery batteries grid import imports imported importing net
    export exports exported exporting feed fed back sent sending send bought buy feedin credit credits earn earned earnings
    free window kwh mj litre litres liter liters l kw
    cost costs costing spend spending spent pay paying paid bill bills money dollars expense expenses expensive cheaper cheap
    save saved saving savings worth value benefit
    use used using usage consume consumed consumption generate generated generation produce produced discharge discharged
    house home household
    most priciest highest high biggest big largest large worst best cheapest lowest low least smallest small top bottom
    broken split
    heat pump heatpump hot hws rinnai air con aircon reverse cycle mitsubishi ovo panels system install installed installing installation
    went go put got getting added adding fitted switch switched switching reduce reduced reduction reductions drop dropped dropping
    impact effect effects plus together combined
  `).trim().split(/\s+/));
  const unknownWords = q => [...new Set((q.toLowerCase().match(/[a-z]+/g) || []).filter(w => !KNOWN.has(w)))];

  /** The second period of a comparison, which may be relative to the first. */
  const WORD_NUMBERS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  function comparisonPeriod(text, first) {
    const q = text.toLowerCase(), len = daysBetween(first.start, first.end);
    // "this year compared to last": the bare "last" takes its unit from the first period.
    const unit = first.label.match(/^This (week|month|quarter|year|summer|autumn|fall|winter|spring)\b/i);
    if (unit && /^\s*(?:the\s+)?last(?:\s+one)?\s*[?.!]*\s*$/.test(q)) { const p = parsePeriod(`last ${unit[1].toLowerCase()}`); if (p && !p.error) return p; }
    const ago = q.match(/\b(\d{1,2}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\s+years?\s+(?:ago|earlier|before|back|prior)\b/);
    if (ago && !/\b20\d{2}\b/.test(q) && (WORD_NUMBERS[ago[1]] || +ago[1]) > 1) {
      const n = WORD_NUMBERS[ago[1]] || +ago[1], base = first.label.replace(/\s*\(so far\)/, '');
      const label = /\b20\d{2}\b/.test(base) ? base.replace(/\b(20\d{2})\b/g, y => String(+y - n)) : `Same ${/^Last 12 months$/.test(base) ? '12 months' : base.toLowerCase()}, ${n} years earlier`;
      return span(shiftMonths(first.start, -12 * n), shiftMonths(first.end, -12 * n), label);
    }
    if (/same (?:time|period|months?|days?) last year|a year (?:earlier|before|ago)|^\s*(?:the\s+)?(?:same\s+)?last year\s*$/.test(q) && !/\b20\d{2}\b/.test(q)) {
      const start = shiftMonths(first.start, -12), end = shiftMonths(first.end, -12);
      const label = /\b20\d{2}\b/.test(first.label) ? first.label.replace(/\b(20\d{2})\b/g, y => String(+y - 1)).replace(/\s*\(so far\)/, '') : `${first.label.replace(/\s*\(so far\)/, '')} a year earlier`;
      return span(start, end, label);
    }
    if (/\b(previous|prior|preceding|before that|the one before)\b/.test(q) && !/\b20\d{2}\b/.test(q) && !/\b(this|last)\s+(summer|autumn|fall|winter|spring)\b/.test(q)) {
      // Same length, ending the day before the first period starts. Whole months stay whole months.
      const wholeMonths = first.start.endsWith('-01') && first.end === monthEnd(noon(first.end).getFullYear(), noon(first.end).getMonth());
      if (wholeMonths) {
        const months = (noon(first.end).getFullYear() - noon(first.start).getFullYear()) * 12 + noon(first.end).getMonth() - noon(first.start).getMonth() + 1;
        const start = shiftMonths(first.start, -months);
        return span(start, shift(first.start, -1), `Previous ${months === 1 ? 'month' : months + ' months'}`);
      }
      const end = shift(first.start, -1), named = first.label.match(/^(?:Last|Past)\s+(?:(\d+)\s+)?(day|week|fortnight|month|year)s?$/i);
      if (named) {
        const n = +(named[1] || 1), unit = named[2].toLowerCase();
        const start = unit === 'month' ? shift(shiftMonths(end, -n), 1) : unit === 'year' ? shift(shiftMonths(end, -12 * n), 1) : shift(end, -len + 1);
        return span(start, end, `Previous ${n === 1 ? unit : `${n} ${unit}s`}`);
      }
      return span(shift(end, -len + 1), end, `Previous ${len} days`);
    }
    const p = parsePeriod(text);
    if (p && !p.error) return p;
    return null;
  }

  /**
   * Answers with the site's own rules. Returns true once an answer is shown, or {unsure} without
   * showing anything when the question has words or a shape the rules do not cover.
   */
  async function answerLocal(question) {
    const answer = $('askAnswer'); answer.hidden = false;
    const q = question.toLowerCase().trim();
    if (!q) { answer.innerHTML = HELP; return true; }
    const unknown = unknownWords(q);
    if (unknown.length) return { unsure: 'words', unknown };
    const keys = measuresFor(q);
    const today = dayKey(), yesterday = shift(today, -1);

    // Before and after a change to the house: "since the split system went in"
    const found = milestonesIn(q);
    if (found.length) {
      answer.textContent = 'Working it out…';
      const earliest = yearsBefore(found[0].date, found[0].date);
      // The backend only holds recorder days (from Aug 2025); older days come from the archive already loaded.
      const from = shiftMonths(earliest, -12);
      await ensureRange(from < '2025-07-01' ? '2025-07-01' : from, yesterday);
      answer.innerHTML = answerMilestones(found, q); return true;
    }

    // Comparison: "A vs B", "A compared to B", "was A more than B"
    const split = q.split(/\s+(?:compared?\s+(?:to|with)|vs\.?|versus|against|than)\s+/);
    if (split.length >= 2) {
      const first = parsePeriod(split[0]);
      // A period still running ("2026") is compared up to yesterday; the other is compared per day.
      if (first && !first.error && first.end > yesterday && first.start <= yesterday) { first.end = yesterday; first.label = `${first.label} (so far)`; }
      const second = first && !first.error ? comparisonPeriod(split.slice(1).join(' '), first) : null;
      if (first && !first.error && second) {
        answer.textContent = 'Working it out…';
        await ensureRange(second.start < first.start ? second.start : first.start, first.end > second.end ? first.end : second.end);
        answer.innerHTML = answerCompare(first, second, keys, /\bmoney|\bsav(?:e|ed|ing|ings)\b|\$|\bcost|\bspend|\bspent|\bcheaper|\bpaid\b/.test(q)); return true;
      }
      return { unsure: 'compare' };
    }

    // Ranking: "most expensive month", "cheapest week this year", "biggest water day"
    const rank = q.match(/\b(most expensive|priciest|highest|biggest|largest|most|worst|best|cheapest|lowest|least|smallest)\b/);
    const unitMatch = q.match(UNIT_RE);
    if (rank && !unitMatch) return { unsure: 'rank' };
    if (rank && unitMatch) {
      const unit = unitOf(unitMatch[1]), highest = !/cheapest|lowest|least|smallest|best/.test(rank[1]);
      const p = parsePeriod(q.replace(UNIT_RE, ' ')) || (unit === 'year' ? span('2019-01-01', yesterday, 'All years') : span(shift(shiftMonths(yesterday, -12), 1), yesterday, 'Last 12 months'));
      if (p.error) { answer.textContent = p.error; return true; }
      answer.textContent = 'Working it out…';
      await ensureRange(p.start, p.end);
      answer.innerHTML = answerRank(p, keys, unit, highest); return true;
    }

    // Breakdown: "by month", "each quarter", "monthly", "per week"
    const breakdown = q.match(/\b(?:by|per|each|every|for each|broken down by|split by)\s+(day|week|month|quarter|year|season)s?\b|\b(daily|weekly|monthly|quarterly|yearly|annual|seasonal)\b(?!\s+(?:average|cost))/);
    if (breakdown) {
      const unit = unitOf(breakdown[1] || breakdown[2]);
      const stripped = q.replace(breakdown[0], ' ');
      const p = parsePeriod(stripped) || ({ day: span(shift(yesterday, -29), yesterday, 'Last 30 days'), week: span(shift(yesterday, -83), yesterday, 'Last 12 weeks'),
        month: span(shift(shiftMonths(yesterday, -12), 1), yesterday, 'Last 12 months'), quarter: span(shift(shiftMonths(yesterday, -24), 1), yesterday, 'Last 2 years'),
        season: span(shift(shiftMonths(yesterday, -24), 1), yesterday, 'Last 2 years'), year: span('2019-01-01', yesterday, 'All years') })[unit];
      if (p.error) { answer.textContent = p.error; return true; }
      answer.textContent = 'Working it out…';
      await ensureRange(p.start, p.end);
      answer.innerHTML = answerBreakdown(p, keys, unit); return true;
    }

    // A single period
    const p = parsePeriod(q);
    if (!p) return { unsure: 'period' };
    if (p.error) { answer.textContent = p.error; return true; }
    if (p.end > today) p.end = today;
    if (p.start > p.end) { answer.innerHTML = `<strong>${esc(p.label)}</strong><br>That period hasn't happened yet.`; return true; }
    answer.textContent = 'Working it out…';
    await ensureRange(p.start, p.end);
    answer.innerHTML = answerTotals(p, keys);
    return true;
  }

  // ---------- Learning from Claude ----------
  // Questions the rules cannot read go to Claude through the backend (passphrase and daily cap there).
  // Claude only rewrites the question into words the rules understand; the rewrite is saved, so
  // the same question is answered for free next time. Claude never sees any figures.
  const PASS_KEY = 'homeInsightsAskPass';
  const normalise = q => String(q || '').toLowerCase().replace(/[^a-z0-9$]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
  const learned = new Map();
  let claudeReady = false, learnedLoad = null, current = '';
  function loadLearned() {
    learnedLoad = learnedLoad || window.HomeInsightsApi.request(cfg.sharedApi, { action: 'askLearned' }).then(json => {
      if (!json?.ok || !Array.isArray(json.learned)) return;
      json.learned.forEach(r => learned.set(normalise(r.question), r));
      claudeReady = !!json.claude;
    }).catch(error => console.warn('Ask learned:', error));
    return learnedLoad;
  }
  const footer = html => $('askAnswer').insertAdjacentHTML('beforeend', `<div class="ask-learned"><small>${html}</small></div>`);

  async function useRewrite(question, r, how) {
    const answer = $('askAnswer');
    if (!r.answerable) {
      answer.innerHTML = esc(r.reason || 'Ask cannot answer that.');
      footer(`${how === 'claude' ? 'Checked with Claude' : 'Checked with Claude earlier'} · <a href="#" data-ask-forget>Wrong?</a>`);
      return;
    }
    const result = await answerLocal(r.rewrite);
    if (result !== true) {
      // A rewrite the rules still cannot read is no use: forget it so it is not reused.
      learned.delete(normalise(question));
      if (how === 'claude') forget(question, true);
      return notSure(question, {}, 'Claude suggested “' + r.rewrite + '”, but Ask could not work that out either.');
    }
    footer(`Read as “${esc(r.rewrite)}”${how === 'claude' ? ' (asked Claude)' : ''} · <a href="#" data-ask-forget>Wrong?</a>`);
  }

  function notSure(question, why, extra = '') {
    const words = why?.unknown?.length ? ` by “${why.unknown.map(esc).join('”, “')}”` : '';
    $('askAnswer').innerHTML = `I'm not sure what you mean${words}.${extra ? `<br><small>${esc(extra)}</small>` : ''}<br><small>${HELP}</small>`;
  }

  async function askClaude(question, why) {
    const answer = $('askAnswer'), pass = localStorage.getItem(PASS_KEY);
    if (!claudeReady) return notSure(question, why);
    if (!pass) {
      notSure(question, why);
      answer.insertAdjacentHTML('afterbegin', '<button type="button" class="ask-claude-btn" data-ask-unlock>Ask Claude</button>');
      return;
    }
    answer.textContent = 'Asking Claude how to read the question…';
    let json;
    try { json = await window.HomeInsightsApi.request(cfg.sharedApi, { action: 'askClaude', payload: JSON.stringify({ question, pass }) }); }
    catch (error) { json = { ok: false, error: error.message }; }
    if (!json?.ok) {
      if (json?.badPass) localStorage.removeItem(PASS_KEY);
      return notSure(question, why, json?.badPass ? 'That passphrase was not accepted.' : json?.limited ? `Claude has been asked ${json.limit} times today, the daily limit.` : (json?.error || 'Claude could not be reached.'));
    }
    const r = { question, answerable: !!json.answerable, rewrite: json.rewrite || '', reason: json.reason || '' };
    learned.set(normalise(question), r);
    return useRewrite(question, r, json.learned ? 'learned' : 'claude');
  }

  async function forget(question, quiet) {
    learned.delete(normalise(question));
    const pass = localStorage.getItem(PASS_KEY);
    if (!pass) return;
    try { await window.HomeInsightsApi.request(cfg.sharedApi, { action: 'askForget', payload: JSON.stringify({ question, pass }) }); }
    catch (error) { console.warn('Ask forget:', error); }
    if (!quiet) footer('Forgotten. Ask it again to have Claude read it afresh.');
  }

  async function answerQuestion(question) {
    const answer = $('askAnswer'); answer.hidden = false;
    current = question;
    if (!normalise(question)) { answer.innerHTML = HELP; return; }
    await loadLearned();
    const saved = learned.get(normalise(question));
    if (saved) return useRewrite(question, saved, 'learned');
    const result = await answerLocal(question);
    if (result !== true) return askClaude(question, result);
    // The rules can be sure and still be wrong; offer Claude's reading instead.
    if (claudeReady && localStorage.getItem(PASS_KEY)) footer('<a href="#" data-ask-claude>Not what you meant?</a>');
  }

  function start() {
    $('askForm')?.addEventListener('submit', event => { event.preventDefault(); answerQuestion($('askInput').value.trim()); });
    $('askAnswer')?.addEventListener('click', event => {
      const t = event.target.closest('[data-ask-forget],[data-ask-unlock],[data-ask-claude]');
      if (!t) return;
      event.preventDefault();
      if (t.matches('[data-ask-forget]')) { t.closest('.ask-learned').remove(); forget(current); }
      else if (t.matches('[data-ask-claude]')) askClaude(current, {});
      else {
        const pass = window.prompt('Passphrase for asking Claude (the ASK_PASSPHRASE set in the backend):');
        if (pass) { localStorage.setItem(PASS_KEY, pass.trim()); askClaude(current, {}); }
      }
    });
    loadLearned();
  }
  window.HomeInsightsAsk = { start, answerQuestion, parsePeriod, measuresFor };
})();
