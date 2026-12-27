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

  function start() {
    const today = dayKey();
    if ($('costDate')) $('costDate').value = today;
    $('costDate')?.addEventListener('change', event => loadServices(event.target.value, event.target.value === today));
    loadServices(today, true);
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
