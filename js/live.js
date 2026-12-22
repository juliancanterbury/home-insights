(() => {
  'use strict';

  const { cfg, $, number, kw, dayKey, upsertDaily } = window.HomeInsights;

  let lastLive = null;
  let pollInFlight = false;

  const setText = (id, value) => {
    const node = $(id);
    if (node) node.textContent = value;
  };

  const setFlow = (selector, active) => {
    
    document.querySelector(selector)?.classList.toggle('paused', !active);
  };

 

  function renderSharedDay(row) {
    if (!row) return;

    upsertDaily(row);

    window.dispatchEvent(
      new CustomEvent('homeinsights:shared-day', {
        detail: row
      })
    );
  }

  function renderLive(payload, serverTime) {
    
    const solar = number(payload.solar);
    const house = number(payload.house);
    const batteryPower = number(payload.batteryPower);
    const soc = number(payload.batterySoc);
    const gridImport = number(payload.gridImport);
    const gridExport = number(payload.gridExport);

    const importing = (gridImport || 0) > 0.02;
    const exporting = (gridExport || 0) > 0.02;
    const charging = (batteryPower || 0) > 0.02;
    const discharging = (batteryPower || 0) < -0.02;

    /*
     * Sigenergy may report 100% while the battery is still completing
     * its final charging or balancing stage. Show 99.9% until charging
     * has stopped, then allow 100.0%.
     */
    const displaySoc =
      soc === null
        ? null
        : charging && soc >= 99.9
          ? 99.9
          : Math.max(0, Math.min(100, soc));

    setText('solarNow', kw(solar));
    setText('solarHeroNow', kw(solar));
    setText(
      'solarState',
      (solar || 0) > 0.02 ? 'Generating' : 'Idle'
    );

    setText('houseNow', kw(house));
    setText('houseState', (house || 0) > 0.02 ? 'Active' : 'Idle');
    setText(
      'gridNow',
      kw(importing ? gridImport : exporting ? gridExport : 0)
    );
    setText(
      'gridState',
      importing ? 'Importing' : exporting ? 'Exporting' : 'Idle'
    );

    const socText =
      displaySoc === null
        ? '--%'
        : `${displaySoc.toFixed(1)}%`;

    setText('batterySoc', socText);
    setText('batteryHeroSoc', socText);

    const status = charging
      ? `Charging ${kw(batteryPower)}`
      : discharging
        ? `Discharging ${kw(batteryPower)}`
        : 'Idle';

    setText('batteryState', status);
    setText('batteryHeroState', status);
    setText('batteryPowerNow', kw(Math.abs(batteryPower)));

    const fill = displaySoc === null ? 0 : displaySoc;

    if ($('batteryFill')) {
      $('batteryFill').style.width = `${fill}%`;
    }

    if ($('batteryHeroFill')) {
      $('batteryHeroFill').style.width = `${fill}%`;
    }

    const storedKwh =
      displaySoc === null
        ? '-- kWh'
        : `${(
            cfg.batteryCapacityKwh *
            displaySoc /
            100
          ).toFixed(1)} kWh stored`;

    setText('batteryHeroKwh', storedKwh);

    setFlow('.path-solar', (solar || 0) > 0.02);
    setFlow('.path-grid', importing || exporting);
    setFlow('.path-battery', charging || discharging);

    $('gridFlow')?.classList.toggle('reverse', exporting);
    $('batteryFlow')?.classList.toggle('reverse', charging);

    const hour = new Date().getHours();
    const freeNow =
      hour >= cfg.freeWindow.start &&
      hour < cfg.freeWindow.end;

    if ($('freeBadge')) {
      $('freeBadge').hidden = !freeNow;
    }

    setText(
      'tariffStatus',
      freeNow
        ? 'Free electricity period active until 14:00'
        : 'OVO free period 11:00–14:00'
    );

    const stamp = new Date(serverTime || Date.now());

    setText(
      'updatedAt',
      `Updated ${stamp.toLocaleTimeString('en-AU', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      })}`
    );

    setText('liveText', 'Live');

    if ($('livePill')) {
      $('livePill').className = 'live-pill live';
    }

    lastLive = payload;

    const sample = {
      time: stamp.toISOString(),
      solar: solar || 0,
      house: house || 0,
      grid: importing
        ? gridImport || 0
        : exporting
          ? -(gridExport || 0)
          : 0,
      battery: batteryPower || 0,
      soc
    };

    window.HomeInsightsCharts?.addLiveSample(sample);

    window.dispatchEvent(
      new CustomEvent('homeinsights:live', {
        detail: sample
      })
    );
  }

  function liveError(message) {
    setText(
      'liveText',
      lastLive ? 'Last values' : 'Unavailable'
    );

    if ($('livePill')) {
      $('livePill').className = 'live-pill error';
    }

    setText(
      'updatedAt',
      lastLive
        ? `Live update interrupted · ${message}`
        : `Live connection unavailable · ${message}`
    );
  }

  // Newest Home Assistant lastUpdated across the live sensors, or null.
  function newestReading(data) {
    let newest = null;
    Object.values(data || {}).forEach(item => {
      const t = Date.parse(item?.lastUpdated);
      if (Number.isFinite(t) && (newest === null || t > newest)) newest = t;
    });
    return newest;
  }

  async function fetchDirect() {
    const response = await fetch(cfg.liveApi, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const json = await response.json();
    if (!json.ok) throw new Error(json.error || 'Backend error');
    return json;
  }

  const SHARED_DAY_EVERY_MS = 60000;
  const STALE_AFTER_MS = 10 * 60000;
  let sharedInFlight = false;
  let lastSharedAt = 0;

  // Daily totals still come from the shared recorder; refresh them on a slower cadence.
  async function refreshSharedDay(force = false) {
    if (!cfg.sharedApi || sharedInFlight) return null;
    if (!force && Date.now() - lastSharedAt < SHARED_DAY_EVERY_MS) return null;
    sharedInFlight = true;
    lastSharedAt = Date.now();
    try {
      const json = await window.HomeInsightsApi.request(cfg.sharedApi);
      if (!json.ok) throw new Error(json.error || 'Backend error');
      if (json.today) renderSharedDay(json.today);
      return json;
    } catch (error) {
      console.warn('Home Insights shared day:', error);
      return null;
    } finally {
      sharedInFlight = false;
    }
  }

  async function poll() {
    if (pollInFlight) return;

    pollInFlight = true;

    try {
      let direct = null;
      if (cfg.liveApi) {
        try {
          direct = await fetchDirect();
        } catch (error) {
          console.warn('Home Insights direct live:', error);
        }
      }

      if (direct) {
        const readingTime = newestReading(direct.data);
        renderLive(direct.data || {}, readingTime || direct.serverTime);

        if (readingTime && Date.now() - readingTime > STALE_AFTER_MS) {
          liveError('sensors have not reported since ' +
            new Date(readingTime).toLocaleTimeString('en-AU', { hour: '2-digit', minute: '2-digit' }));
        } else {
          setText('electricityLiveStatus', 'Home Assistant connected');
        }

        refreshSharedDay();
        return;
      }

      // Direct source unavailable: fall back to the shared backend snapshot.
      const json = await refreshSharedDay(true);
      if (!json) throw new Error('No live source reachable');

      renderLive(json.data || {}, json.serverTime);
      setText('electricityLiveStatus', 'Shared backend connected');
    } catch (error) {
      console.warn('Home Insights live energy:', error);
      liveError(error.message || 'Connection failed');
    } finally {
      pollInFlight = false;
    }
  }

  async function loadSamples(date = dayKey()) {
    if (
      !cfg.sharedApi ||
      !window.HomeInsightsCharts?.setLiveSamples
    ) {
      return;
    }

    try {
      const json = await window.HomeInsightsApi.request(
        cfg.sharedApi,
        {
          action: 'samples',
          date
        }
      );

      if (!json.ok) {
        throw new Error(json.error || 'Backend error');
      }

      const samples = (json.samples || []).map(sample => ({
        time: sample.timestamp,
        solar: sample.solar,
        house: sample.house,
        battery: sample.batteryPower,
        soc: sample.batterySoc,
        grid:
          (sample.gridImport || 0) > 0
            ? sample.gridImport
            : -Math.abs(sample.gridExport || 0)
      }));

      window.HomeInsightsCharts.setLiveSamples(samples);
    } catch (error) {
      console.warn('Shared live samples:', error);
    }
  }

  window.HomeInsightsLive = {
    poll,
    loadSamples,
    renderSharedDay,

    start() {
      window.HomeInsightsCharts?.init();
      poll();
      window.setInterval(poll, cfg.pollMs || 5000);
    }
  };
})();
