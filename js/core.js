(() => {
  'use strict';
  const cfg = window.HOME_INSIGHTS_CONFIG || {};
  const daily = window.HOME_INSIGHTS_DAILY || [];
  const $ = id => document.getElementById(id);
  const money = value => value !== null && value !== undefined && value !== '' && Number.isFinite(+value)
    ? new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(+value)
    : '—';
  const number = item => item && item.available && Number.isFinite(Number(item.value)) ? Number(item.value) : null;
  const kw = value => value === null ? '-- kW' : `${Math.abs(value).toFixed(Math.abs(value) >= 10 ? 1 : 2)} kW`;
  const dayKey = (date = new Date()) => new Intl.DateTimeFormat('en-CA', {
    timeZone: cfg.timezone || 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit'
  }).format(date);
  const upsertDaily = row => {
    if (!row || !row.date) return;
    const index = daily.findIndex(item => String(item.date) === String(row.date));
    if (index >= 0) daily[index] = { ...daily[index], ...row }; else daily.push(row);
  };
  const recordFor = date => daily.find(row => String(row.date) === String(date));
  // The shared recorder returns an all-zero row with no source when it logged nothing for a day.
  const energyKeys = ['solarKwh','loadKwh','importKwh','exportKwh','batteryChargeKwh','batteryDischargeKwh','solarHouse','solarBattery','solarGrid','gridHouse','gridBattery','batteryHouse','electricitySupply','electricityTotal'];
  const isEmptyRecord = row => !row || (!row.source && !row.updatedAt && energyKeys.every(k => !Number(row[k])));
  // Electricity cost for a day. When today's record is empty, fall back to the daily supply charge as an estimate.
  const electricityCost = (date, row = recordFor(date)) => {
    if (!isEmptyRecord(row)) return { value: row.electricityTotal, estimate: false };
    if (String(date) === dayKey() && Number.isFinite(+cfg.dailySupplyCharge)) return { value: +cfg.dailySupplyCharge, estimate: true };
    return { value: null, estimate: false };
  };
  window.HomeInsights = { cfg, daily, $, money, number, kw, dayKey, upsertDaily, recordFor, isEmptyRecord, electricityCost };
})();
