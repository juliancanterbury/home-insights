/**
 * Home Insights Energy Engine v2
 *
 * Purpose:
 * - Preserve raw sensor readings.
 * - Create an exactly balanced live-power snapshot.
 * - Calculate canonical source-to-destination flows.
 * - Provide diagnostics for sensor mismatch.
 *
 * Current battery convention:
 * - Positive battery power = charging.
 * - Negative battery power = discharging.
 */

const ENERGY_ENGINE_VERSION = '2.0.0';

/**
 * Converts a value to a finite number.
 */
function energyNumber_(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number)
    ? number
    : (fallback === undefined ? 0 : fallback);
}

/**
 * Prevents tiny floating-point remnants such as 0.0000000004.
 */
function energyClean_(value) {
  const number = energyNumber_(value, 0);

  if (Math.abs(number) < 0.000001) {
    return 0;
  }

  return Number(number.toFixed(6));
}

/**
 * Ensures a value cannot be negative.
 */
function energyPositive_(value) {
  return Math.max(0, energyNumber_(value, 0));
}

/**
 * Creates an exactly balanced energy snapshot.
 *
 * Required raw fields:
 * {
 *   timestamp,
 *   solar,
 *   house,
 *   battery,
 *   batterySoc,
 *   gridImport,
 *   gridExport
 * }
 *
 * Battery convention:
 * battery > 0 = charging
 * battery < 0 = discharging
 */
function energyBalance(raw) {
  raw = raw || {};

  const timestamp =
    raw.timestamp ||
    new Date().toISOString();

  const solar =
    energyPositive_(raw.solar);

  const rawHouse =
    energyPositive_(raw.house);

  const battery =
    energyNumber_(raw.battery, 0);

  const batterySoc =
    raw.batterySoc === undefined ||
    raw.batterySoc === null
      ? null
      : Math.max(
          0,
          Math.min(
            100,
            energyNumber_(raw.batterySoc, 0)
          )
        );

  const gridImport =
    energyPositive_(raw.gridImport);

  const gridExport =
    energyPositive_(raw.gridExport);

  const batteryCharge =
    Math.max(0, battery);

  const batteryDischarge =
    Math.max(0, -battery);

  /*
   * Conservation of energy:
   *
   * solar
   * + grid import
   * + battery discharge
   *
   * =
   *
   * house load
   * + battery charge
   * + grid export
   *
   * House load is derived from the other measured values so that
   * every displayed snapshot balances exactly.
   */
  const calculatedHouse =
    solar +
    gridImport +
    batteryDischarge -
    batteryCharge -
    gridExport;

  const balancedHouse =
    Math.max(0, calculatedHouse);

  const houseCorrection =
    balancedHouse - rawHouse;

  /*
   * Solve canonical flows.
   *
   * Priority:
   * 1. Solar supplies the house.
   * 2. Battery discharge supplies remaining house demand.
   * 3. Grid supplies remaining house demand.
   * 4. Remaining solar charges the battery.
   * 5. Grid supplies any remaining battery charging.
   * 6. Remaining solar exports to the grid.
   */

  const solarHouse =
    Math.min(solar, balancedHouse);

  const houseAfterSolar =
    Math.max(0, balancedHouse - solarHouse);

  const batteryHouse =
    Math.min(
      batteryDischarge,
      houseAfterSolar
    );

  const gridHouse =
    Math.max(
      0,
      houseAfterSolar - batteryHouse
    );

  const solarAfterHouse =
    Math.max(
      0,
      solar - solarHouse
    );

  const solarBattery =
    Math.min(
      batteryCharge,
      solarAfterHouse
    );

  const gridBattery =
    Math.max(
      0,
      batteryCharge - solarBattery
    );

  const solarGrid =
    Math.max(
      0,
      solarAfterHouse - solarBattery
    );

  /*
   * Check the balanced snapshot.
   */
  const totalSources =
    solar +
    gridImport +
    batteryDischarge;

  const totalDestinations =
    balancedHouse +
    batteryCharge +
    gridExport;

  const balanceResidual =
    totalSources - totalDestinations;

  /*
   * Check that calculated flows reconcile with each source
   * and destination.
   */
  const solarFlowResidual =
    solar -
    (
      solarHouse +
      solarBattery +
      solarGrid
    );

  const houseFlowResidual =
    balancedHouse -
    (
      solarHouse +
      batteryHouse +
      gridHouse
    );

  const batteryChargeResidual =
    batteryCharge -
    (
      solarBattery +
      gridBattery
    );

  const batteryDischargeResidual =
    batteryDischarge -
    batteryHouse;

  const gridImportResidual =
    gridImport -
    (
      gridHouse +
      gridBattery
    );

  const gridExportResidual =
    gridExport -
    solarGrid;

  const largestFlowResidual = Math.max(
    Math.abs(solarFlowResidual),
    Math.abs(houseFlowResidual),
    Math.abs(batteryChargeResidual),
    Math.abs(batteryDischargeResidual),
    Math.abs(gridImportResidual),
    Math.abs(gridExportResidual)
  );

  /*
   * Confidence is descriptive only.
   * It does not change the balanced result.
   *
   * A correction below 0.05 kW receives close to 100%.
   * Larger discrepancies reduce confidence gradually.
   */
  const confidence =
    Math.max(
      0,
      Math.min(
        100,
        100 - Math.abs(houseCorrection) * 20
      )
    );

  return {
    engineVersion: ENERGY_ENGINE_VERSION,
    timestamp: timestamp,

    raw: {
      solar: energyClean_(solar),
      house: energyClean_(rawHouse),
      battery: energyClean_(battery),
      batterySoc: batterySoc,
      gridImport: energyClean_(gridImport),
      gridExport: energyClean_(gridExport)
    },

    balanced: {
      solar: energyClean_(solar),
      house: energyClean_(balancedHouse),

      battery: energyClean_(battery),
      batteryCharge:
        energyClean_(batteryCharge),
      batteryDischarge:
        energyClean_(batteryDischarge),

      batterySoc: batterySoc,

      gridImport:
        energyClean_(gridImport),
      gridExport:
        energyClean_(gridExport)
    },

    flows: {
      solarHouse:
        energyClean_(solarHouse),

      solarBattery:
        energyClean_(solarBattery),

      solarGrid:
        energyClean_(solarGrid),

      batteryHouse:
        energyClean_(batteryHouse),

      gridHouse:
        energyClean_(gridHouse),

      gridBattery:
        energyClean_(gridBattery)
    },

    diagnostics: {
      rawHouse:
        energyClean_(rawHouse),

      balancedHouse:
        energyClean_(balancedHouse),

      houseCorrection:
        energyClean_(houseCorrection),

      totalSources:
        energyClean_(totalSources),

      totalDestinations:
        energyClean_(totalDestinations),

      balanceResidual:
        energyClean_(balanceResidual),

      flowResiduals: {
        solar:
          energyClean_(solarFlowResidual),

        house:
          energyClean_(houseFlowResidual),

        batteryCharge:
          energyClean_(batteryChargeResidual),

        batteryDischarge:
          energyClean_(batteryDischargeResidual),

        gridImport:
          energyClean_(gridImportResidual),

        gridExport:
          energyClean_(gridExportResidual)
      },

      largestFlowResidual:
        energyClean_(largestFlowResidual),

      confidencePercent:
        Number(confidence.toFixed(1)),

      balanced:
        Math.abs(balanceResidual) < 0.0001
    }
  };
}

/**
 * Test case based on the discrepancy observed in Home Insights.
 */
function testEnergyEngine() {
  const result = energyBalance({
    timestamp: new Date().toISOString(),

    solar: 4.16,
    house: 1.71,

    // Positive means charging.
    battery: 4.75,
    batterySoc: 55.5,

    gridImport: 2.51,
    gridExport: 0
  });

  Logger.log(
    JSON.stringify(
      result,
      null,
      2
    )
  );

  if (!result.diagnostics.balanced) {
    throw new Error(
      'Energy Engine failed to balance the test snapshot.'
    );
  }

  return result;
}

/**
 * Additional tests covering charging, discharging and exporting.
 */
function testEnergyEngineAllModes() {
  const tests = [
    {
      name: 'Charging from solar and grid',
      raw: {
        solar: 4.16,
        house: 1.71,
        battery: 4.75,
        batterySoc: 55.5,
        gridImport: 2.51,
        gridExport: 0
      }
    },

    {
      name: 'Battery supplying the house',
      raw: {
        solar: 0,
        house: 0.70,
        battery: -0.70,
        batterySoc: 82.4,
        gridImport: 0,
        gridExport: 0
      }
    },

    {
      name: 'Solar supplying house and export',
      raw: {
        solar: 5.50,
        house: 1.20,
        battery: 0,
        batterySoc: 100,
        gridImport: 0,
        gridExport: 4.30
      }
    },

    {
      name: 'Grid supplying house',
      raw: {
        solar: 0,
        house: 1.35,
        battery: 0,
        batterySoc: 25,
        gridImport: 1.35,
        gridExport: 0
      }
    }
  ];

  const results = tests.map(function(test) {
    const result = energyBalance(test.raw);

    if (!result.diagnostics.balanced) {
      throw new Error(
        'Failed test: ' + test.name
      );
    }

    return {
      name: test.name,
      result: result
    };
  });

  Logger.log(
    JSON.stringify(
      results,
      null,
      2
    )
  );

  return results;
}
