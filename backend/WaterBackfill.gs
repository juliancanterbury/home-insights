/**
 * One-off: copy daily water use from Home Assistant's long-term statistics into the Water sheet.
 *
 * The Yarra Valley Water integration stores its history (about the last 30 days) as long-term
 * statistics, not as sensor history, so the recorder in Code.gs only sees each new day as it
 * arrives. This reads the statistics directly.
 *
 * 1. In Home Assistant open Developer tools → Statistics, find "<your address> water consumption"
 *    and copy its Statistic ID.
 * 2. Paste it into STATISTIC_ID below, save, choose backfillWaterHistory and click Run.
 * The ID is remembered, so later runs need no edit. Safe to run more than once.
 */
function backfillWaterHistory(){
  const STATISTIC_ID='PASTE_STATISTIC_ID_HERE';
  const DAYS=60;
  const p=PropertiesService.getScriptProperties();
  const id=String(STATISTIC_ID).startsWith('PASTE_')?p.getProperty('WATER_STATISTIC_ID'):String(STATISTIC_ID).trim();
  if(!id)throw new Error('Paste the water consumption Statistic ID into backfillWaterHistory() first.');
  p.setProperty('WATER_STATISTIC_ID',id);

  const today=dateKey_(new Date());
  const request={
    statistic_ids:[id],
    start_time:new Date(dayStartMs_(addDays_(today,-DAYS))).toISOString(),
    end_time:new Date(dayStartMs_(today)).toISOString(),
    period:'day',
    types:['change'],
    units:{volume:'L'}
  };
  let response;
  try{response=haPost_('/api/services/recorder/get_statistics?return_response',request);}
  catch(err){
    // Older recorders may not accept a unit conversion; retry in the statistic's own unit.
    if(!/HTTP 400/.test(String(err&&err.message)))throw err;
    delete request.units;
    response=haPost_('/api/services/recorder/get_statistics?return_response',request);
  }

  const days=waterDaysFromStatistics_(response,id,today);
  if(!days.length)throw new Error('Home Assistant returned no daily statistics for '+id+'. Check the Statistic ID. Response: '+JSON.stringify(response).slice(0,300));
  days.forEach(d=>writeWaterDay_({date:d.date,litres:d.litres,source:'Yarra Valley Water via HA statistics',updatedAt:new Date().toISOString()}));
  const message='Water history: wrote '+days.length+' days, '+days[0].date+' to '+days[days.length-1].date+'.';
  Logger.log(message);
  return message;
}

/** Daily rows from a recorder.get_statistics response. Complete days only (never today). */
function waterDaysFromStatistics_(response,id,today){
  const stats=(response&&response.service_response&&response.service_response.statistics)||{};
  const list=stats[id]||[];
  const when=v=>typeof v==='number'?new Date(v<1e12?v*1000:v):new Date(v);
  const byDate={};
  list.forEach(s=>{
    const start=when(s.start),litres=Number(s.change);
    if(isNaN(start)||!Number.isFinite(litres))return;
    const date=dateKey_(start);
    if(date<today)byDate[date]=Math.round(litres*1000)/1000;
  });
  return Object.keys(byDate).sort().map(date=>({date:date,litres:byDate[date]}));
}
