/**
 * Home Insights Live Energy Adapter v1
 *
 * Reads the six configured Home Assistant entities,
 * passes them through EnergyEngine v2,
 * and returns one balanced live snapshot.
 */

function getBalancedLiveSnapshot_() {
  const map = entityMap_();

  const missingRoles = ROLES.filter(function(role) {
    return !map[role];
  });

  if (missingRoles.length) {
    throw new Error(
      'Missing configured entities: ' + missingRoles.join(', ')
    );
  }

  const states = haGet_('/api/states');
  const byId = {};

  states.forEach(function(state) {
    byId[state.entity_id] = state;
  });

  const missingEntities = ROLES.filter(function(role) {
    return !byId[map[role]];
  });

  if (missingEntities.length) {
    throw new Error(
      'Home Assistant entities not found: ' +
      missingEntities.map(function(role) {
        return role + '=' + map[role];
      }).join(', ')
    );
  }

  const raw = {
    timestamp: new Date().toISOString(),

    solar: stateKw_(
      byId[map.solar],
      false
    ),

    house: stateKw_(
      byId[map.house],
      false
    ),

    battery: stateKw_(
      byId[map.batteryPower],
      false
    ),

    batterySoc: stateKw_(
      byId[map.batterySoc],
      true
    ),

    gridImport: stateKw_(
      byId[map.gridImport],
      false
    ),

    gridExport: stateKw_(
      byId[map.gridExport],
      false
    )
  };

  return energyBalance(raw);
}

/**
 * Converts a balanced snapshot into the format currently expected
 * by the Home Insights website.
 */
function balancedSnapshotPayload_(snapshot) {
  const item = function(value) {
    return {
      available: Number.isFinite(Number(value)),
      value: Number(value)
    };
  };

  return {
    solar: item(snapshot.balanced.solar),
    house: item(snapshot.balanced.house),

    batteryPower: item(
      snapshot.balanced.battery
    ),

    batterySoc: item(
      snapshot.balanced.batterySoc
    ),

    gridImport: item(
      snapshot.balanced.gridImport
    ),

    gridExport: item(
      snapshot.balanced.gridExport
    ),

    flows: snapshot.flows,
    diagnostics: snapshot.diagnostics,
    engineVersion: snapshot.engineVersion,
    timestamp: snapshot.timestamp
  };
}

/**
 * Test against the current live Home Assistant readings.
 */
function testBalancedLiveSnapshot() {
  const snapshot = getBalancedLiveSnapshot_();

  Logger.log(
    JSON.stringify(
      snapshot,
      null,
      2
    )
  );

  if (!snapshot.diagnostics.balanced) {
    throw new Error(
      'The live snapshot did not balance.'
    );
  }

  return snapshot;
}
