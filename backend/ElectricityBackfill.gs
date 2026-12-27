/**
 * Fill in electricity days the live recorder missed or only partly recorded, from Home Assistant.
 *
 * The recorder in Code.gs builds each day from its own one-minute samples, so a day it could not run
 * for (for example while Google storage was full) is missing or short. Home Assistant has its own copy:
 *   - raw sensor history, kept for about 10 days by default: used when it covers the whole day;
 *   - long-term statistics (hourly averages of each power sensor), kept indefinitely: used otherwise.
 * Totals for solar, house use, grid import and export come out the same either way. With hourly
 * averages the split between solar, battery and grid supplying the house is an approximation.
 *
 * 1. Choose previewElectricityGaps and click Run: it only lists what it would change.
 * 2. Choose backfillElectricityGaps and click Run to write those days to the Daily sheet.
 * Only rows from the live recorder (or no row at all) are replaced, and only when Home Assistant has
 * more of the day than the sheet. Today is never touched. Safe to run more than once.
 */
const BACKFILL_DAYS = 45;
const BACKFILL_ROLES = ['solar', 'house', 'batteryPower', 'gridImport', 'gridExport'];
const RAW_HISTORY_DAYS = 9;

function previewElectricityGaps() { return electricityBackfill_(false); }
function backfillElectricityGaps() { return electricityBackfill_(true); }

function electricityBackfill_(write) {
  const map = entityMap_();
  const missing = BACKFILL_ROLES.filter(r => !map[r]);
  if (missing.length) throw new Error('Missing configured entities: ' + missing.join(', '));
  const today = dateKey_(new Date()), first = addDays_(today, -BACKFILL_DAYS), last = addDays_(today, -1);
  const existing = {};
  readDailyRange_(first, last).forEach(r => { existing[r.date] = r; });
  const hourly = hourlyPowerStatistics_(map, first, today);

  const lines = [], changes = [];
  for (let date = first; date <= last; date = addDays_(date, 1)) {
    const row = existing[date] || null;
    if (row && row.source && row.source !== 'Shared live recorder') continue; // imported or manual rows stay
    let rebuilt = dayFromStatistics_(date, hourly);
    if (date >= addDays_(today, -RAW_HISTORY_DAYS)) {
      const raw = dayFromRawHistory_(date, map);
      if (raw) rebuilt = raw;
    }
    if (!rebuilt || rebuilt.coverage < 0.9) {
      if (!row || row.loadKwh < 1) lines.push(date + '  ' + (row ? 'short' : 'missing') + ', but Home Assistant has only ' + Math.round(100 * (rebuilt ? rebuilt.coverage : 0)) + '% of the day');
      continue;
    }
    const have = row ? row.loadKwh : 0, found = rebuilt.row.loadKwh;
    // Small differences between the two sources are normal; only a clearly short day is replaced.
    if (row && found <= have + Math.max(1, have * 0.1)) continue;
    changes.push(rebuilt.row);
    lines.push(date + '  ' + (row ? 'short' : 'missing') + ': house ' + have.toFixed(1) + ' → ' + found.toFixed(1) + ' kWh, import ' + (row ? row.importKwh : 0).toFixed(1) + ' → ' + rebuilt.row.importKwh.toFixed(1) + ' kWh, $' + (row ? row.electricityTotal : 0).toFixed(2) + ' → $' + rebuilt.row.electricityTotal.toFixed(2) + '  (' + rebuilt.row.dataQuality + ')');
  }
  if (write) { changes.forEach(r => writeDaily_(r)); if (changes.length) sortDailySheet_(); }
  const message = (write ? 'Wrote ' : 'Would write ') + changes.length + ' day' + (changes.length === 1 ? '' : 's') + ' (' + first + ' to ' + last + ').\n' + (lines.join('\n') || 'Every day in the range is complete.');
  Logger.log(message);
  return message;
}

/** Hourly mean power (kW) for each role, keyed by the hour's start time in ms. */
function hourlyPowerStatistics_(map, first, endDate) {
  const ids = BACKFILL_ROLES.map(r => map[r]);
  const request = { statistic_ids: ids, start_time: new Date(dayStartMs_(first)).toISOString(), end_time: new Date(dayStartMs_(endDate)).toISOString(), period: 'hour', types: ['mean'], units: { power: 'kW' } };
  let response, scale = {};
  try { response = haPost_('/api/services/recorder/get_statistics?return_response', request); }
  catch (err) {
    if (!/HTTP 400/.test(String(err && err.message))) throw err;
    // Older recorders may not convert units: read each sensor's unit and scale W to kW ourselves.
    delete request.units;
    response = haPost_('/api/services/recorder/get_statistics?return_response', request);
    const states = haStates_(ids);
    ids.forEach(id => { const u = String((states[id] && states[id].attributes && states[id].attributes.unit_of_measurement) || '').toLowerCase(); scale[id] = u === 'w' ? 0.001 : u === 'mw' ? 1000 : 1; });
  }
  const stats = (response && response.service_response && response.service_response.statistics) || {};
  const when = v => typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : new Date(v).getTime();
  const byHour = {};
  BACKFILL_ROLES.forEach(role => {
    (stats[map[role]] || []).forEach(s => {
      const t = when(s.start), v = Number(s.mean);
      if (!Number.isFinite(t) || !Number.isFinite(v)) return;
      (byHour[t] = byHour[t] || {})[role] = v * (scale[map[role]] || 1);
    });
  });
  return byHour;
}

/** One day's totals from hourly means. coverage = share of the day's hours that had every sensor. */
function dayFromStatistics_(date, byHour) {
  const start = dayStartMs_(date), end = dayStartMs_(addDays_(date, 1)), row = blankDaily_(date);
  let hours = 0, covered = 0;
  for (let t = start; t < end; t += 3600000) {
    hours++;
    const v = byHour[t];
    if (!v || BACKFILL_ROLES.some(r => !Number.isFinite(v[r]))) continue;
    covered++;
    accumulate_(row, v, new Date(t), 1);
  }
  if (!covered) return null;
  finishCosts_(row);
  row.source = 'Sigenergy via Home Assistant';
  row.dataQuality = 'backfill from HA hourly statistics' + (covered < hours ? ' (' + covered + ' of ' + hours + ' hours)' : '');
  row.updatedAt = new Date().toISOString();
  return { row: row, coverage: covered / hours };
}

/** One day from raw sensor history, only if every sensor's history covers the start of the day. */
function dayFromRawHistory_(date, map) {
  const start = new Date(dayStartMs_(date)), end = new Date(dayStartMs_(addDays_(date, 1)));
  const ids = ROLES.map(r => map[r]).filter(Boolean).join(',');
  const path = '/api/history/period/' + encodeURIComponent(start.toISOString()) + '?filter_entity_id=' + encodeURIComponent(ids) + '&end_time=' + encodeURIComponent(end.toISOString()) + '&minimal_response&no_attributes';
  let histories;
  try { histories = haGet_(path); } catch (err) { console.warn('Raw history for ' + date + ' unavailable: ' + (err && err.message || err)); return null; }
  const byEntity = {};
  (histories || []).forEach(series => { if (series && series[0] && series[0].entity_id) byEntity[series[0].entity_id] = series; });
  const startsInTime = BACKFILL_ROLES.every(role => {
    const s = normaliseSeries_(byEntity[map[role]] || [], false);
    return s.length && s[0].t <= start.getTime() + 15 * 60000;
  });
  if (!startsInTime) return null; // purged or patchy: use the hourly statistics instead
  const row = integrateDay_(date, start, end, map, byEntity);
  row.source = 'Sigenergy via Home Assistant';
  row.dataQuality = 'backfill from HA recorder history';
  row.updatedAt = new Date().toISOString();
  return { row: row, coverage: 1 };
}
