(() => {
  'use strict';
  const bills=[['2021-03-26',377.75],['2021-06-24',241.89],['2021-09-20',291.62],['2021-12-31',326.55],['2022-03-28',336.22],['2022-07-01',235.51],['2022-09-26',291.97],['2022-12-23',266.18],['2023-03-24',343.17],['2023-06-28',267.44],['2023-09-25',240.61],['2023-12-22',283.98],['2024-03-26',343.18],['2024-06-21',316.60],['2024-09-17',271.84],['2024-12-18',375.50],['2025-03-25',464.50],['2025-06-23',346.36],['2025-09-16',304.67],['2025-12-19',348.73],['2026-03-24',489.25],['2026-06-22',299.45],['2026-09-15',327.40],['2026-12-18',336.09]];
  // Itemised Yarra Valley Water bills (read from the PDFs in Gmail by backend/BillsFromGmail.gs).
  // Keyed by the bill date above: [usage kL, usage charges, water supply, sewerage, waterways & drainage, parks].
  // Bills before Sep 2023 use an older layout and only their totals are recorded.
  const details={
    '2023-09-25':[16.662,53.60,20.26,115.72,29.70,21.33],'2023-12-22':[29,96.97,20.26,115.72,29.70,21.33],
    '2024-03-26':[46,158.20,20.04,114.46,29.38,21.10],'2024-06-21':[39,131.62,20.03,114.47,29.38,21.10],
    '2024-09-17':[23,78.73,20.86,119.50,30.77,21.98],'2024-12-18':[50,182.39,20.86,119.50,30.77,21.98],
    '2025-03-25':[71,275.59,20.41,116.90,30.10,21.50],'2025-06-23':[44,155.35,20.64,118.19,30.44,21.74],
    '2025-09-16':[30,106.69,21.26,122.58,31.51,22.63],'2025-12-19':[42,150.75,21.26,122.58,31.51,22.63],
    '2026-03-24':[73,295.57,20.80,119.92,30.82,22.14],'2026-06-22':[29,103.60,21.04,121.26,31.16,22.39],
    '2026-09-15':[32,121.57,22.30,127.37,32.91,23.25],'2026-12-18':[34,130.26,22.30,127.37,32.91,23.25]
  };
  const itemised=date=>{const d=details[date];if(!d)return null;const [usageKl,usage,supply,sewerage,waterways,parks]=d;return{usageKl,usage,supply,sewerage,waterways,parks,service:supply+sewerage+waterways+parks}};
  const dayMs=86400000,key=d=>d.toISOString().slice(0,10);
  function apply(start,end,total,extend=false){const a=new Date(start+'T12:00:00Z'),b=new Date(end+'T12:00:00Z'),days=Math.max(1,Math.round((b-a)/dayMs)),daily=total/days,item=itemised(end),last=extend?new Date(key(new Date())+'T12:00:00Z'):b;for(let d=new Date(a.getTime()+dayMs);d<=last;d=new Date(d.getTime()+dayMs))window.HomeInsights.upsertDaily({date:key(d),waterTotal:daily,waterBillTotal:total,waterBillingStart:start,waterBillingEnd:end,waterSource:extend?'Latest bill daily average':'Actual bill interval',...(item?{waterService:item.service/days,waterUsage:item.usage/days,waterLitres:extend&&d>b?null:item.usageKl*1000/days}:{})});}
  for(let i=1;i<bills.length;i++)apply(bills[i-1][0],bills[i][0],bills[i][1]);
  const previous=bills.at(-2),latest=bills.at(-1);apply(previous[0],latest[0],latest[1],true);
  window.HOME_INSIGHTS_WATER_BILLS=bills.map(([date,total],i)=>{const item=itemised(date),start=bills[i-1]?.[0];
    if(item&&Math.abs(item.usage+item.service-total)>0.011)console.warn('Water bill',date,'parts do not add up to',total);
    return{date,total,start,days:start?Math.round((new Date(date)-new Date(start))/dayMs):null,...(item||{})}});
})();
