(() => {
  'use strict';
  // Daily use from the Yarra Valley Water digital meter, recorded by the shared backend (action=water).
  const $ = id => document.getElementById(id);
  const setText = (id, value) => { const node = $(id); if (node) node.textContent = value; };
  const litres = v => `${Math.round(v).toLocaleString('en-AU')} L`;
  const dayLabel = date => new Date(`${date}T12:00:00`).toLocaleDateString('en-AU', { weekday: 'short', day: 'numeric', month: 'short' });
  const REFRESH_MS = 30 * 60000;
  const money = v => new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(v);
  const dayKey = d => window.HomeInsights?.dayKey ? window.HomeInsights.dayKey(d) : new Date(d).toISOString().slice(0, 10);
  const median = values => { const s = values.slice().sort((a, b) => a - b), m = Math.floor(s.length / 2); return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

  /** Fixed daily charges plus usage for the given litres, from the tariff in data.js. */
  function costFor(litresUsed) {
    const tariff = window.HomeInsights?.cfg?.water;
    if (!tariff || !Number.isFinite(+litresUsed)) return null;
    return tariff.fixedPerDay + litresUsed / 1000 * tariff.usagePerKl;
  }

  /**
   * Metered water cost for a date. Today is never complete (readings arrive the next morning),
   * so today uses the latest metered day.
   */
  function costForDate(date) {
    const days = window.HomeInsightsWaterDaily?.days || [];
    const today = dayKey(new Date());
    const day = date === today ? days.filter(d => d.date < today).at(-1) : days.find(d => d.date === date);
    if (!day) return null;
    const cost = costFor(day.litres);
    if (cost === null) return null;
    const yesterday = dayKey(new Date(Date.now() - 86400000));
    const fixed = window.HomeInsights.cfg.water.fixedPerDay;
    const cents = v => Math.round(v * 100) / 100; // parts shown to the cent add up to the total shown
    return { date: day.date, litres: day.litres, cost, fixed, usage: cents(cost) - cents(fixed), label: day.date === yesterday ? 'yesterday' : new Date(`${day.date}T12:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }) };
  }

  function renderChart(days) {
    const box = $('waterDigitalChart'); if (!box) return;
    const shown = days.slice(-30);
    if (!shown.length) { box.innerHTML = ''; return; }
    const W = 1000, H = 330, p = { l: 55, r: 25, t: 25, b: 52 }, base = H - p.b;
    const max = Math.max(1, ...shown.map(d => d.litres)), step = (W - p.l - p.r) / shown.length, bw = Math.max(6, step * 0.6);
    let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Litres used per day">`;
    for (let i = 0; i < 5; i++) {
      const y = p.t + i * (base - p.t) / 4;
      svg += `<line class="water-grid" x1="${p.l}" x2="${W - p.r}" y1="${y}" y2="${y}"/><text class="water-x" x="${p.l - 8}" y="${y + 4}" text-anchor="end">${Math.round(max * (1 - i / 4))}</text>`;
    }
    const labelEvery = Math.ceil(shown.length / 8);
    shown.forEach((d, i) => {
      const x = p.l + step * i + step / 2, h = d.litres / max * (base - p.t);
      const weekend = [0, 6].includes(new Date(`${d.date}T12:00:00`).getDay());
      svg += `<rect class="water-bill-bar${weekend ? ' water-weekend' : ''}" x="${x - bw / 2}" y="${base - h}" width="${bw}" height="${h}" rx="3"><title>${dayLabel(d.date)}: ${litres(d.litres)}</title></rect>`;
      if (i % labelEvery === 0 || i === shown.length - 1) svg += `<text class="water-x" x="${x}" y="${H - 20}">${new Date(`${d.date}T12:00:00`).toLocaleDateString('en-AU', { day: 'numeric', month: 'short' })}</text>`;
    });
    svg += `<rect class="water-bill-bar water-weekend" x="${W - p.r - 78}" y="6" width="10" height="10" rx="2"/><text class="water-x" x="${W - p.r - 62}" y="15" style="text-anchor:start">Weekend</text>`;
    box.innerHTML = svg + '</svg>';
  }

  function render(json) {
    const section = $('waterDigital'); if (!section) return;
    const days = (json.days || []).filter(d => Number.isFinite(+d.litres)).map(d => ({ date: d.date, litres: +d.litres }));
    const latest = json.latest || null;
    window.HomeInsightsWaterDaily = { days, latest };
    window.dispatchEvent(new CustomEvent('homeinsights:water-daily', { detail: window.HomeInsightsWaterDaily }));
    if (!days.length && !latest) {
      section.hidden = !json.configured;
      setText('waterDigitalNote', 'Waiting for the first full day from Yarra Valley Water. Readings arrive the following morning.');
      return;
    }
    section.hidden = false;
    const last = days.at(-1) || (latest ? { date: latest.date, litres: +latest.litres } : null);
    setText('waterLatestUsage', last ? litres(last.litres) : '—');
    const lastCost = last ? costFor(last.litres) : null;
    setText('waterDigitalDate', last ? `${dayLabel(last.date)}${lastCost === null ? '' : ` · ${money(lastCost)}`}` : '—');
    // Typical day: the median ignores one-off spikes such as a tap left running.
    const month = days.slice(-30).map(d => d.litres), typical = median(month);
    const average = month.length ? month.reduce((s, v) => s + v, 0) / month.length : null;
    const typicalCost = typical === null ? null : costFor(typical);
    setText('waterDigitalAvg', typical === null ? '—' : `${litres(typical)}/day`);
    setText('waterDigitalAvgNote', typical === null ? 'Builds up from the first day' : `median of ${month.length} day${month.length === 1 ? '' : 's'}${typicalCost === null ? '' : ` · ${money(typicalCost)}/day`} · average ${litres(average)}`);
    const hour = latest && Number.isFinite(+latest.hourlyLitres) && latest.hourlyLitres !== null ? +latest.hourlyLitres : null;
    setText('waterDigitalHour', hour === null ? '—' : litres(hour));
    const reading = latest?.lastReading ? new Date(latest.lastReading) : null;
    setText('waterDigitalReading', reading && !isNaN(reading) ? `meter reported ${reading.toLocaleString('en-AU', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : 'latest reported hour');
    setText('waterDigitalNote', `${days.length} day${days.length === 1 ? '' : 's'} recorded since the digital meter was connected. Readings arrive the following morning.`);
    renderChart(days);
    // Refresh the household cost cards now that metered water is known.
    const picked = document.getElementById('costDate')?.value, today = dayKey(new Date());
    window.HomeInsightsCosts?.renderServices(picked || today, !picked || picked === today);
    if (picked && picked !== today) window.HomeInsightsCosts?.renderServices(today, true);
  }

  async function load() {
    const api = window.HomeInsights?.cfg?.sharedApi;
    if (!api || !window.HomeInsightsApi) return;
    try {
      const json = await window.HomeInsightsApi.request(api, { action: 'water' });
      // A backend without the water route answers with the live snapshot, which has no days.
      if (!json?.ok || !Array.isArray(json.days)) return;
      render(json);
    } catch (error) {
      console.warn('Digital water meter:', error);
    }
  }

  window.HomeInsightsWaterMeter = {
    start() { load(); window.setInterval(load, REFRESH_MS); },
    load,
    costFor,
    costForDate
  };
})();
