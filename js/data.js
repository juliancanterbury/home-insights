window.HOME_INSIGHTS_CONFIG = {
  liveApi: 'https://script.google.com/macros/s/AKfycbzRFtNQjssui4ta4LRDHI6BA6CpNA_Jqt3TXq5n3Up00av_GXkmV01LU00JK1iMGU6mMg/exec',
  sharedApi: 'https://script.google.com/macros/s/AKfycbwBycR2e-4xsEXcbv2TjRW1TmuVvQyLxGkhtcksJbiQHy92E--IwybX-L1YUL6W0QY3XA/exec',
  pollMs: 5000,
  batteryCapacityKwh: 16,
  importRate: 0.24821,
  dailySupplyCharge: 1.09725,
  feedInRate: 0.01,
  freeWindow: { start: 11, end: 14 },
  timezone: 'Australia/Melbourne',
  // Yarra Valley Water, from the bill issued 18 Dec 2026.
  // Fixed: water supply 22.30 + sewerage 127.37 + waterways 32.91 + parks 23.25 for 1 Oct - 31 Dec (92 days).
  // Usage: water and sewer, step 1 (0-440 L/day averaged over the bill), per kL.
  water: {
    fixedPerDay: 205.83 / 92, usagePerKl: 3.8313, tariffSource: 'YVW bill 18 Dec 2026',
    charges: { period: '1 Oct – 31 Dec 2026', days: 92, items: [['Water supply system', 22.30], ['Sewerage system', 127.37], ['Waterways and drainage (Melbourne Water)', 32.91], ['Parks (Parks Victoria)', 23.25]] },
    usage: { label: 'Water and sewer usage, step 1 (0–440 L/day)', period: '15 Sep – 18 Dec 2026' }
  }
};
window.HOME_INSIGHTS_DAILY = [];
