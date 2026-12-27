(() => {
  'use strict';
  const { cfg, $, money } = window.HomeInsights;

  // Merri-bek City Council valuation and rate notice for 1 July 2026 – 30 June 2027 (issued 30 Jul 2026).
  // Rates are levied on the property's Capital Improved Value (CIV); the valuation itself is left out
  // because this site is public.
  const COUNCIL = {
    title: 'Merri-bek City Council rates',
    period: { start: '2026-07-01', end: '2027-06-30', label: '1 July 2026 – 30 June 2027' },
    issued: '30 Jul 2026',
    groups: [
      { name: 'Council rates and charges', items: [
        ['Residential rate', 3275.31, '0.00233951 × CIV'],
        ['General rubbish – 80 L weekly', 191.64],
        ['Food & garden organics – 240 L weekly', 196.16],
        ['Mixed recycling – 240 L fortnightly', 71.71],
        ['Glass recycling – 120 L four-weekly', 16.90]
      ] },
      { name: 'State Government charges', items: [
        ['Emergency Services and Volunteers Fund – rate', 242.20, '0.000173 × CIV'],
        ['Emergency Services and Volunteers Fund – fixed', 139.00]
      ] }
    ],
    total: 4132.92,
    instalments: [['2026-09-30', 1033.92], ['2026-11-30', 1033.00], ['2027-02-28', 1033.00], ['2027-05-31', 1033.00]]
  };

  // Annual rate notices, from the PDFs in Gmail (Moreland until Sep 2022, then Merri-bek).
  // rate = council residential rate, rateInDollar = its rate on CIV, waste = all bin charges,
  // levy = the State's fire/emergency levy (FSPL until 2024-25, ESVF from 2025-26).
  const HISTORY = [
    { year: '2021–22', issued: '2021-07-27', rate: 2671.13, rateInDollar: 0.0024283, waste: 247.03, levy: 114.00 + 64.90, levyName: 'Fire Services Property Levy', cap: 1.5, total: 3097.06 },
    { year: '2022–23', issued: '2022-07-26', rate: 2805.69, rateInDollar: 0.0021175, waste: 275.22, levy: 117.00 + 70.23, levyName: 'Fire Services Property Levy', cap: 1.75, total: 3268.14 },
    { year: '2023–24', issued: '2023-07-28', rate: 3115.20, rateInDollar: 0.0022656, waste: 136.27 + 54.05 + 91.36 + 14.73, levy: 125.00 + 63.25, levyName: 'Fire Services Property Levy', cap: 3.5, total: 3599.86, note: 'four separate bin charges from this year' },
    { year: '2024–25', issued: '2024-07-26', rate: 3270.96, rateInDollar: 0.0023364, waste: 148.07 + 57.50 + 100.49 + 17.31, levy: 132.00 + 121.80, levyName: 'Fire Services Property Levy', cap: 2.75, total: 3848.13 },
    { year: '2025–26', issued: '2025-07-22', rate: 3224.21, rateInDollar: 0.0023883, waste: 166.31 + 55.61 + 211.49 + 17.81, levy: 136.00 + 233.55, levyName: 'Emergency Services and Volunteers Fund', cap: 3, total: 4044.98, note: 'food & garden bin charged as “New”' },
    { year: '2026–27', issued: '2026-07-30', rate: 3275.31, rateInDollar: 0.00233951, waste: 191.64 + 71.71 + 196.16 + 16.90, levy: 139.00 + 242.20, levyName: 'Emergency Services and Volunteers Fund', cap: 2.75, total: 4132.92 }
  ];
  HISTORY.filter(h => !h.missing).forEach(h => {
    if (Math.abs(h.rate + h.waste + h.levy - h.total) > 0.011) console.warn('Rates', h.year, 'parts do not add up to', h.total);
  });

  const esc = value => String(value).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const pretty = key => new Date(`${key}T12:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' });
  const today = () => window.HomeInsights.dayKey();
  const daysIn = ({ start, end }) => Math.round((new Date(`${end}T12:00:00`) - new Date(`${start}T12:00:00`)) / 86400000) + 1;
  const row = (label, value, note = '') => `<div class="rates-row"><span>${esc(label)}${note ? `<small>${esc(note)}</small>` : ''}</span><b>${value}</b></div>`;
  const cents = (value, digits = 2) => `${(value * 100).toFixed(digits)}¢`;

  function councilHtml() {
    const days = daysIn(COUNCIL.period), perDay = COUNCIL.total / days, now = today();
    const next = COUNCIL.instalments.find(([date]) => date >= now);
    const groups = COUNCIL.groups.map(group => {
      const subtotal = group.items.reduce((s, [, v]) => s + v, 0);
      return `<div class="rates-group"><h3>${esc(group.name)}<span>${money(subtotal)}</span></h3>${group.items.map(([label, value, note]) => row(label, money(value), note)).join('')}</div>`;
    }).join('');
    const instalments = COUNCIL.instalments.map(([date, amount]) => {
      const state = date < now ? 'past' : date === next?.[0] ? 'next' : '';
      return `<div class="rates-row ${state}"><span>${pretty(date)}${state === 'next' ? '<small>next instalment</small>' : state === 'past' ? '<small>due date passed</small>' : ''}</span><b>${money(amount)}</b></div>`;
    }).join('');
    return `<section class="rates-section"><p class="eyebrow">Council rates · ${esc(COUNCIL.period.label)}</p>
      <div class="rates-hero">
        <div><span>Annual total</span><strong>${money(COUNCIL.total)}</strong><small>notice issued ${esc(COUNCIL.issued)}</small></div>
        <div><span>Per day</span><strong>${money(perDay)}</strong><small>${money(perDay * 7)} a week · ${money(COUNCIL.total / 12)} a month</small></div>
        <div><span>Next instalment</span><strong>${next ? money(next[1]) : '—'}</strong><small>${next ? `due ${pretty(next[0])}` : 'all instalments due'}</small></div>
      </div>
      <div class="rates-grid"><div class="rates-card"><h2>What the rates pay for</h2>${groups}<div class="rates-row total"><span>Total</span><b>${money(COUNCIL.total)}</b></div></div>
      <div class="rates-card"><h2>Quarterly instalments</h2>${instalments}<p class="chart-note">Ten monthly instalments are available instead, by council direct debit only.</p></div></div></section>`;
  }

  function tariffsHtml() {
    const water = cfg.water, gas = window.HomeInsightsGasV2?.tariff?.();
    const waterQuarter = water.charges.items.reduce((s, [, v]) => s + v, 0);
    const waterCard = `<div class="rates-card"><h2>Water <small>Yarra Valley Water · ${esc(water.tariffSource.replace(/^YVW /, ''))}</small></h2>
      <div class="rates-group"><h3>Service charges · ${esc(water.charges.period)}<span>${money(water.fixedPerDay)}/day</span></h3>
      ${water.charges.items.map(([label, value]) => row(label, money(value))).join('')}${row(`Total for ${water.charges.days} days`, money(waterQuarter))}</div>
      <div class="rates-group"><h3>Usage<span>$${water.usagePerKl.toFixed(4)}/kL</span></h3>
      ${row(water.usage.label, `${cents(water.usagePerKl / 1000, 3)}/L`, `billed ${water.usage.period}`)}
      ${row('A typical 300 L day', money(water.fixedPerDay + 0.3 * water.usagePerKl), `${money(water.fixedPerDay)} service + ${money(0.3 * water.usagePerKl)} usage`)}</div></div>`;
    const electricCard = `<div class="rates-card"><h2>Electricity</h2>
      ${row('Daily supply charge', money(cfg.dailySupplyCharge))}
      ${row('Grid import', `${cents(cfg.importRate)}/kWh`, `free ${cfg.freeWindow.start}:00–${cfg.freeWindow.end}:00`)}
      ${row('Feed-in credit', `${cents(cfg.feedInRate, 1)}/kWh`)}</div>`;
    const gasCard = gas ? `<div class="rates-card"><h2>Gas</h2>
      ${row('Daily supply charge', money(gas.supplyDaily))}
      ${row('Usage', `${Number(gas.rateCents).toFixed(2)}¢/MJ`)}
      ${row('Energy per meter unit', `${gas.mjPerUnit} MJ`, 'change these on the Gas page')}</div>` : '';
    return `<section class="rates-section"><p class="eyebrow">Tariffs used for daily costs</p><div class="rates-grid three">${waterCard}${electricCard}${gasCard}</div></section>`;
  }

  /** Itemised water bills: usage, effective price per kL and fixed charges per quarter. */
  function waterHistoryHtml() {
    const bills = (window.HOME_INSIGHTS_WATER_BILLS || []).filter(b => b.service && b.days).slice().reverse();
    if (!bills.length) return '';
    const rows = bills.map(b => {
      const perDay = b.usageKl * 1000 / b.days, price = b.usage / b.usageKl, high = perDay > 440;
      return `<tr class="${high ? 'rates-step2' : ''}"><td>${pretty(b.date)}</td><td>${b.days}</td><td>${b.usageKl.toLocaleString('en-AU', { maximumFractionDigits: 1 })} kL<small>${Math.round(perDay)} L/day${high ? ' · above 440' : ''}</small></td><td>$${price.toFixed(2)}</td><td>${money(b.usage)}</td><td>${money(b.service)}</td><td><b>${money(b.total)}</b></td></tr>`;
    }).join('');
    return `<section class="rates-section"><p class="eyebrow">Water bills · price history</p><div class="rates-card"><h2>What each quarter cost <small>Usage price is the bill's usage charges ÷ kL used. Quarters averaging above 440 L a day (highlighted) can have part of their usage charged at the higher step 2 price, which shows as a higher $/kL.</small></h2>
      <div class="rates-table-wrap"><table class="rates-table"><thead><tr><th>Bill</th><th>Days</th><th>Used</th><th>Usage $/kL</th><th>Usage</th><th>Service</th><th>Total</th></tr></thead><tbody>${rows}</tbody></table></div></div></section>`;
  }

  function historyHtml() {
    let previous = null;
    const rows = HISTORY.map(h => {
      if (h.missing) { previous = null; return `<tr class="rates-missing"><td>${h.year}</td><td colspan="6">Notice not read yet</td></tr>`; }
      const change = previous ? (h.total / previous.total - 1) * 100 : null;
      const gap = previous === null && HISTORY.indexOf(h) > 0;
      previous = h;
      return `<tr><td>${h.year}<small>rate cap ${h.cap}%</small></td><td>${money(h.rate)}<small>${(h.rateInDollar * 100).toFixed(4)}¢ per $</small></td><td>${money(h.waste)}${h.note ? `<small>${esc(h.note)}</small>` : ''}</td><td>${money(h.levy)}<small>${h.levyName === 'Fire Services Property Levy' ? 'fire levy' : 'emergency fund'}</small></td><td><b>${money(h.total)}</b></td><td>${money(h.total / 365)}</td><td>${change === null ? (gap ? '—' : '') : `${change >= 0 ? '+' : '−'}${Math.abs(change).toFixed(1)}%`}</td></tr>`;
    }).reverse().join('');
    const known = HISTORY.filter(h => !h.missing), first = known[0], last = known.at(-1);
    const years = Number(last.year.slice(0, 4)) - Number(first.year.slice(0, 4));
    const growth = (Math.pow(last.total / first.total, 1 / years) - 1) * 100;
    return `<section class="rates-section"><p class="eyebrow">Council rates · history</p><div class="rates-card"><h2>How the yearly bill has changed <small>Up ${money(last.total - first.total)} (${((last.total / first.total - 1) * 100).toFixed(0)}%) from ${first.year} to ${last.year}, about ${growth.toFixed(1)}% a year. The council's rate cap limits the average increase in council rates, not waste charges or the State levy.</small></h2>
      <div class="rates-table-wrap"><table class="rates-table"><thead><tr><th>Year</th><th>Council rate</th><th>Waste</th><th>State levy</th><th>Total</th><th>Per day</th><th>Change</th></tr></thead><tbody>${rows}</tbody></table></div></div></section>`;
  }

  function render() {
    if (!$('ratesCouncil')) return;
    $('ratesIntro').textContent = 'Fixed yearly and quarterly charges, and the prices Home Insights uses to cost each day. Council rates are not included in the daily household totals.';
    $('ratesCouncil').innerHTML = councilHtml() + historyHtml();
    $('ratesTariffs').innerHTML = tariffsHtml() + waterHistoryHtml();
  }

  window.HomeInsightsRates = {
    start() { render(); window.addEventListener('hashchange', () => { if (location.hash === '#/rates') render(); }); },
    render,
    council: COUNCIL,
    history: HISTORY
  };
})();
