(() => {
  'use strict';
  const { cfg, $, money, dayKey, recordFor, upsertDaily, isEmptyRecord, electricityCost } = window.HomeInsights;
  const setText = (id, value) => { const node = $(id); if (node) node.textContent = value; };

  function renderElectricity(date) {
    const found = recordFor(date), cost = electricityCost(date, found);
    const row = isEmptyRecord(found) ? (cost.estimate ? { electricitySupply: cost.value } : {}) : found;
    setText('electricityTotal', money(cost.value));
    setText('electricityDetailTotal', money(cost.value));
    setText('supplyCost', money(row?.electricitySupply));
    setText('paidEnergyCost', money(row?.paidEnergyCost));
    setText('freeEnergyUsed', Number.isFinite(+row?.freeImportKwh) ? `${(+row.freeImportKwh).toFixed(2)} kWh` : '— kWh');
    setText('exportCredit', Number.isFinite(+row?.exportCredit) ? `−${money(Math.abs(+row.exportCredit))}` : '—');
    setText('solarToday', Number.isFinite(+row?.solarKwh) ? `${(+row.solarKwh).toFixed(2)} kWh` : '—');
    setText('loadToday', Number.isFinite(+row?.loadKwh) ? `${(+row.loadKwh).toFixed(2)} kWh` : '—');
    setText('importToday', Number.isFinite(+row?.importKwh) ? `${(+row.importKwh).toFixed(2)} kWh` : '—');
    setText('exportToday', Number.isFinite(+row?.exportKwh) ? `${(+row.exportKwh).toFixed(2)} kWh` : '—');
    setText('solarHeroToday', Number.isFinite(+row?.solarKwh) ? `Today ${(+row.solarKwh).toFixed(2)} kWh` : 'Today — kWh');
  }

  function renderServices(date, includeHome = false) {
    const existing=id=>{const text=$(id)?.textContent||'';if(!/\d/.test(text))return null;const value=Number(text.replace(/[^0-9.-]/g,''));return Number.isFinite(value)?value:null;};
    const row = recordFor(date), cost = electricityCost(date, row), electric = cost.value, gas = Number.isFinite(+row?.gasTotal) ? +row.gasTotal : existing('costGas'), metered = window.HomeInsightsWaterMeter?.costForDate(date), water = metered ? metered.cost : Number.isFinite(+row?.waterTotal) ? +row.waterTotal : existing('costWater');
    const known = [electric, gas, water].filter(value => value !== null && value !== undefined && value !== '' && Number.isFinite(+value));
    const total = known.length ? known.reduce((sum, value) => sum + +value, 0) : null;
    setText('costElectricity', money(electric)); setText('costGas', money(gas)); setText('costWater', money(water));
    setText('costTotal', money(total));
    const waterNote = metered ? (metered.date === date ? 'metered' : metered.label + ' · metered') : 'daily average';
    const homeWaterNote = document.querySelector('#homeWaterCost + em'); if (homeWaterNote) homeWaterNote.textContent = waterNote;
    setText('costWaterCaption', metered ? `${money(metered.fixed)} service + ${money(metered.usage)} usage · ${Math.round(metered.litres)} L ${metered.label === 'yesterday' ? 'yesterday' : 'on ' + metered.label}` : row?.waterService ? `${money(row.waterService)} service + ${money(row.waterTotal - row.waterService)} usage · bill average` : row?.waterSource || 'Latest bill daily average');
    const waterDetail = $('serviceWater')?.querySelector('p'), tariff = cfg.water;
    if (waterDetail) waterDetail.textContent = metered
      ? `Service charges ${money(metered.fixed)}/day (water supply, sewerage, waterways and parks: ${money(tariff.fixedPerDay * 92)} a quarter) + usage ${Math.round(metered.litres)} L × $${tariff.usagePerKl.toFixed(4)}/kL = ${money(metered.usage)}. Today's reading arrives tomorrow, so today shows the last metered day.`
      : row?.waterService
      ? `Bill average for ${row.waterBillingStart} to ${row.waterBillingEnd}: the $${(+row.waterBillTotal).toFixed(2)} bill spread over its days, ${money(row.waterService)}/day service charges + ${money(row.waterTotal - row.waterService)}/day usage.`
      : 'Before the digital meter, water is the bill total averaged across its billing period. Bills before Sep 2023 are not itemised, so service and usage are combined.';
    const note = document.querySelector('#homeElectricityCost + em');
    if (note) note.textContent = cost.estimate ? 'supply only · recorder offline' : 'running cost';
    if (includeHome) { setText('homeElectricityCost', money(electric)); setText('homeGasCost', money(gas)); setText('homeWaterCost', money(water)); setText('homeTotalCost', money(total)); }
  }

  async function fetchDay(date) {
    if (!cfg.sharedApi) return recordFor(date);
    const json = await window.HomeInsightsApi.request(cfg.sharedApi, { action: 'day', date });
    if (!json.ok) throw new Error(json.error || 'Backend error');
    const row = json.day || json.today; if (row) upsertDaily(row);
    return row;
  }

  async function loadElectricity(date) {
    try { await fetchDay(date); } catch (error) { console.warn('Shared electricity day:', error); }
    renderElectricity(date);
  }

  async function loadServices(date, includeHome = false) {
    try { await fetchDay(date); } catch (error) { console.warn('Shared services day:', error); }
    renderServices(date, includeHome);
  }

  const MONTHS = ['january','february','march','april','may','june','july','august','september','october','november','december'];
  const ALL = ['electricity','gas','water'], LABELS = { electricity: 'Electricity', gas: 'Gas', water: 'Water' };
  const keyOf = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const shift = (key, days) => { const d = new Date(`${key}T12:00:00`); d.setDate(d.getDate() + days); return keyOf(d); };
  const pretty = key => new Date(`${key}T12:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const span = (start, end, label) => ({ start, end, label });

  /**
   * Work out the period a question asks about. Relative periods ("last 7 days", "this month")
   * end yesterday, the last complete day: today has no metered water and a partial electricity day.
   */
  function parseQuestion(question) {
    const q = question.toLowerCase(), found = ALL.filter(service => q.includes(service)), services = found.length ? found : ALL;
    const today = dayKey(), yesterday = shift(today, -1), now = new Date(`${today}T12:00:00`);
    const withServices = period => ({ ...period, services });

    if (/\btoday\b/.test(q)) return withServices({ date: today, label: 'Today (so far)' });
    if (/\byesterday\b/.test(q)) return withServices({ date: yesterday, label: `Yesterday · ${pretty(yesterday)}` });

    const count = q.match(/\b(?:last|past|previous)\s+(\d{1,3})\s+(day|week|fortnight|month)s?\b/);
    if (count) {
      const n = +count[1], unit = count[2];
      const start = unit === 'month' ? (() => { const d = new Date(`${yesterday}T12:00:00`); d.setMonth(d.getMonth() - n); return shift(keyOf(d), 1); })()
        : shift(yesterday, -(n * ({ day: 1, week: 7, fortnight: 14 })[unit]) + 1);
      return withServices(span(start, yesterday, `Last ${n} ${unit}${n === 1 ? '' : 's'}`));
    }
    const rolling = q.match(/\b(?:past|last)\s+(fortnight)\b|\bpast\s+(week|month|year)\b/);
    if (rolling) {
      const unit = rolling[1] || rolling[2], days = { week: 7, fortnight: 14, month: 30, year: 365 }[unit];
      return withServices(span(shift(yesterday, -days + 1), yesterday, `Past ${unit}`));
    }
    const calendar = q.match(/\b(this|last|previous)\s+(week|month|year)\b/);
    if (calendar) {
      const [, which, unit] = calendar, back = which !== 'this';
      let start, end;
      if (unit === 'week') { // Monday to Sunday
        const monday = shift(today, -((now.getDay() + 6) % 7));
        start = back ? shift(monday, -7) : monday; end = back ? shift(monday, -1) : yesterday;
      } else if (unit === 'month') {
        const first = new Date(now.getFullYear(), now.getMonth() - (back ? 1 : 0), 1);
        start = keyOf(first); end = back ? keyOf(new Date(now.getFullYear(), now.getMonth(), 0)) : yesterday;
      } else {
        const year = now.getFullYear() - (back ? 1 : 0);
        start = `${year}-01-01`; end = back ? `${year}-12-31` : yesterday;
      }
      if (end < start) return { error: `There isn't a complete day in this ${unit} yet. Try "yesterday" or "last ${unit}".` };
      return withServices(span(start, end, `${which === 'this' ? 'This' : 'Last'} ${unit}`));
    }
    const monthYear = q.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/);
    const exact = q.match(/\b(\d{1,2})\s+(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{4})\b/);
    if (exact) return withServices({ date: `${exact[3]}-${String(MONTHS.indexOf(exact[2]) + 1).padStart(2, '0')}-${exact[1].padStart(2, '0')}` });
    if (monthYear) {
      const month = MONTHS.indexOf(monthYear[1]) + 1, year = +monthYear[2], mm = String(month).padStart(2, '0');
      return withServices(span(`${year}-${mm}-01`, `${year}-${mm}-${new Date(year, month, 0).getDate()}`, `${monthYear[1][0].toUpperCase()}${monthYear[1].slice(1)} ${year}`));
    }
    if (q.includes('this time last year')) { const d = new Date(now); d.setFullYear(d.getFullYear() - 1); return withServices({ date: keyOf(d) }); }
    const year = q.match(/\b(20\d{2})\b/);
    if (year) return withServices(span(`${year[1]}-01-01`, `${year[1]}-12-31`, year[1]));
    return { error: 'Try a date or a period, for example “7 April 2026”, “last 7 days”, “this month”, “last week” or “March 2026”.' };
  }

  /** One service's cost for one day, priced the same way as the service cards. */
  function serviceCost(service, date, row) {
    if (service === 'electricity') { const value = electricityCost(date, row).value; return Number.isFinite(+value) && value !== null ? +value : null; }
    if (service === 'gas') { const value = window.HomeInsightsGasV2?.dailyCostFor(date); if (Number.isFinite(value)) return value; }
    if (service === 'water') { const metered = date === dayKey() ? null : window.HomeInsightsWaterMeter?.costForDate(date); if (metered) return metered.cost; }
    const fallback = Number(row?.[`${service}Total`] ?? (service === 'gas' ? row?.gasCost : service === 'water' ? row?.waterCost : null));
    return row && Number.isFinite(fallback) ? fallback : null;
  }

  async function answerQuestion(question) {
    const parsed = parseQuestion(question), answer = $('askAnswer'); answer.hidden = false;
    if (parsed.error) { answer.textContent = parsed.error; return; }
    if (parsed.date) { parsed.start = parsed.end = parsed.date; parsed.label = parsed.label || pretty(parsed.date); }
    if (parsed.end > dayKey()) parsed.end = dayKey();
    if (parsed.start > parsed.end) { answer.innerHTML = `<strong>${parsed.label}</strong><br>That period hasn't happened yet.`; return; }
    answer.textContent = 'Working it out…';
    try {
      const json = await window.HomeInsightsApi.request(cfg.sharedApi, { action: 'range', start: parsed.start, end: parsed.end });
      if (json?.ok) (json.days || json.rows || []).forEach(upsertDaily);
    } catch (error) { console.warn('Ask range:', error); }
    const dates = []; for (let d = parsed.start; d <= parsed.end; d = shift(d, 1)) dates.push(d);
    const totals = parsed.services.map(service => {
      let value = 0, missing = 0;
      dates.forEach(date => { const cost = serviceCost(service, date, recordFor(date)); if (cost === null) missing++; else value += cost; });
      return { service, name: LABELS[service], value, missing };
    });
    const known = totals.filter(t => t.missing < dates.length);
    if (!known.length) { answer.innerHTML = `<strong>No history available</strong><br>There are no records for ${parsed.label.toLowerCase().startsWith('last') ? 'the ' : ''}${parsed.label}.`; return; }
    const range = dates.length === 1 ? '' : ` · ${pretty(parsed.start)} – ${pretty(parsed.end)} (${dates.length} days)`;
    const sum = known.reduce((s, t) => s + t.value, 0);
    const lines = totals.map(t => `<div><b>${t.name}</b> ${t.missing === dates.length ? (t.service === 'water' && parsed.start === dayKey() ? 'meter reading arrives tomorrow' : 'no data') : money(t.value)}${t.missing && t.missing < dates.length ? ` <small>(${t.missing} day${t.missing === 1 ? '' : 's'} missing)</small>` : ''}</div>`).join('');
    const notes = [];
    if (dates.length > 1) notes.push(`about ${money(sum / dates.length)} a day`);
    if (parsed.services.includes('gas')) notes.push('gas is averaged between meter readings');
    answer.innerHTML = `<strong>${parsed.label}${range}</strong>${lines}<br><strong>Total ${money(sum)}</strong>${notes.length ? `<br><small>${notes.join(' · ')}</small>` : ''}`;
  }

  function start() {
    const today = dayKey();
    if ($('costDate')) $('costDate').value = today;
    $('costDate')?.addEventListener('change', event => loadServices(event.target.value, event.target.value === today));
    loadServices(today, true);
    $('askForm')?.addEventListener('submit', event => { event.preventDefault(); answerQuestion($('askInput').value.trim()); });
    window.addEventListener('homeinsights:shared-day', event => {
      upsertDaily(event.detail);
      if (event.detail.date === today) {
        renderServices(today, true);
        if ((window.HomeInsightsElectricityDate?.selectedDate || today) === today) renderElectricity(today);
      }
    });
  }
  window.HomeInsightsCosts = { start, loadElectricity, loadServices, renderElectricity, renderServices };
})();
