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

  function render() {
    if (!$('ratesCouncil')) return;
    $('ratesIntro').textContent = 'Fixed yearly and quarterly charges, and the prices Home Insights uses to cost each day. Council rates are not included in the daily household totals.';
    $('ratesCouncil').innerHTML = councilHtml();
    $('ratesTariffs').innerHTML = tariffsHtml() + waterHistoryHtml();
  }

  window.HomeInsightsRates = {
    start() { render(); window.addEventListener('hashchange', () => { if (location.hash === '#/rates') render(); }); },
    render,
    council: COUNCIL
  };
})();
