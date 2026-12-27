/*
 * Home Insights — shared backend (Apps Script project "HOME INSIGHTS — SHARED BACKEND").
 * Copy of the deployed Code.gs. EnergyEngine.gs and LiveEnergy.gs are the project's other files.
 *
 * Changes in 2026-12 (everything else as before):
 * - pollLiveSource fetches only the configured entities (batched) instead of all of /api/states.
 * - Today's totals are rebuilt from the tail of the Samples sheet, not the whole sheet.
 * - samples for a date are located by binary search instead of reading every row.
 * - Old samples are trimmed without reading the whole timestamp column each minute.
 * - Yarra Valley Water (yvw integration) daily usage is recorded to a "Water" sheet,
 *   served by action=water.
 */
const HI = {
  timezone: 'Australia/Melbourne',
  spreadsheetName: 'Home Insights Shared Data',
  sigenergyStartDate: '2025-08-06',
  importRate: 0.24821,
  feedInRate: 0.01,
  dailySupplyCharge: 1.09725,
  freeStartHour: 11,
  freeEndHour: 14,
  pollMinutes: 1,
  historyStepMinutes: 5,
  historyDaysPerRun: 1,
  sampleRetentionDays: 120
};
const ROLES = ['solar','house','batteryPower','batterySoc','gridImport','gridExport'];
const DAILY_HEADERS = ['date','solarKwh','loadKwh','importKwh','freeImportKwh','paidImportKwh','exportKwh','batteryChargeKwh','batteryDischargeKwh','solarHouse','solarBattery','solarGrid','gridHouse','gridBattery','batteryHouse','electricitySupply','paidEnergyCost','exportCredit','electricityTotal','source','dataQuality','updatedAt'];
const SAMPLE_HEADERS = ['timestamp','solar','house','batteryPower','batterySoc','gridImport','gridExport'];
const METER_HEADERS = ['id','kind','date','value','source','notes','imageUrl','updatedAt'];
const WATER_HEADERS = ['date','litres','source','updatedAt'];

function setup(){
  const props=PropertiesService.getScriptProperties();
  let id=props.getProperty('SPREADSHEET_ID');
  let ss=id?SpreadsheetApp.openById(id):SpreadsheetApp.create(HI.spreadsheetName);
  props.setProperty('SPREADSHEET_ID',ss.getId());
  ensureSheet_(ss,'Daily',DAILY_HEADERS);
  ensureSheet_(ss,'Samples',SAMPLE_HEADERS);
  ensureSheet_(ss,'Meter Readings',METER_HEADERS);
  ensureSheet_(ss,'Water',WATER_HEADERS);
  const settings=ensureSheet_(ss,'Settings',['setting','value','notes']);
  const rows=[
    ['HA_BASE_URL',props.getProperty('HA_BASE_URL')||'','Nabu Casa URL, no trailing slash'],
    ['SIGENERGY_START_DATE',props.getProperty('SIGENERGY_START_DATE')||HI.sigenergyStartDate,'YYYY-MM-DD'],
    ['BATTERY_POSITIVE_IS_CHARGE',props.getProperty('BATTERY_POSITIVE_IS_CHARGE')||'true','Set false if battery power is positive while discharging'],
    ...ROLES.map(r=>['ENTITY_'+r.toUpperCase(),props.getProperty('ENTITY_'+r.toUpperCase())||'','Select in Entity Discovery then run saveEntityMappingFromDiscovery']),
    ...Object.keys(WATER_ROLES).map(k=>[WATER_ROLES[k].property,props.getProperty(WATER_ROLES[k].property)||'','Yarra Valley Water; found by discoverWaterEntities()'])
  ];
  settings.getRange(2,1,Math.max(rows.length,settings.getMaxRows()-1),3).clearContent();
  settings.getRange(2,1,rows.length,3).setValues(rows);
  replaceTrigger_('pollLiveSource',HI.pollMinutes);
  return 'Ready: '+ss.getUrl();
}

function configureHomeAssistant(){
  const CONFIG={
    baseUrl: 'PASTE_NABU_CASA_URL_HERE',
    token: 'PASTE_LONG_LIVED_ACCESS_TOKEN_HERE'
  };
  if(String(CONFIG.baseUrl).startsWith('PASTE_')||String(CONFIG.token).startsWith('PASTE_')) throw new Error('Replace only the URL and token placeholders first.');
  const props=PropertiesService.getScriptProperties();
  props.setProperty('HA_BASE_URL',String(CONFIG.baseUrl).replace(/\/$/,''));
  props.setProperty('HA_TOKEN',String(CONFIG.token));
  testHomeAssistant();
  setup();
  return 'Home Assistant connected. You may now remove the token text from Code.gs because it is stored privately in Script Properties.';
}

function testHomeAssistant(){
  const states=haGet_('/api/states');
  return 'Connected to Home Assistant. '+states.length+' entities returned.';
}

/** Optional Cockpit setup. Only entities listed here can receive commands. */
function configureCockpitEntities(){
  const controls=[
    // {id:'split',entity:'climate.living_room',name:'Split system',kind:'mode',modes:['off','heat','cool','auto']},
    // {id:'hot_water',entity:'switch.hot_water',name:'Hot water',kind:'toggle'},
    // {id:'hall_light',entity:'light.hall',name:'Hall light',kind:'toggle'}
  ];
  const infrastructure={
    // internet:'binary_sensor.internet',
    // network:'sensor.internet_latency'
  };
  PropertiesService.getScriptProperties().setProperty('COCKPIT_CONTROLS',JSON.stringify(controls));
  PropertiesService.getScriptProperties().setProperty('COCKPIT_INFRASTRUCTURE',JSON.stringify(infrastructure));
  return 'Cockpit configured with '+controls.length+' allow-listed controls.';
}

function discoverSigenergyEntities(){
  const states=haGet_('/api/states');
  const rows=states.filter(s=>{
    const a=s.attributes||{};
    const text=(s.entity_id+' '+(a.friendly_name||'')+' '+(a.device_class||'')+' '+(a.unit_of_measurement||'')).toLowerCase();
    const likely=text.includes('sigen')||text.includes('sigenergy')||['power','energy','battery'].includes(String(a.device_class||'').toLowerCase());
    const useful=['w','kw','%','wh','kwh'].includes(String(a.unit_of_measurement||'').toLowerCase());
    return likely&&useful;
  }).map(s=>{
    const a=s.attributes||{};
    return [suggestRole_(s),'',s.entity_id,a.friendly_name||'',s.state,a.unit_of_measurement||'',a.device_class||'',s.last_updated||''];
  });
  const sh=ensureSheet_(ss_(),'Entity Discovery',['suggested role','use as role','entity_id','friendly_name','state','unit','device_class','last_updated']);
  sh.clearContents(); sh.getRange(1,1,1,8).setValues([['suggested role','use as role','entity_id','friendly_name','state','unit','device_class','last_updated']]).setFontWeight('bold');
  if(rows.length) sh.getRange(2,1,rows.length,8).setValues(rows);
  const rule=SpreadsheetApp.newDataValidation().requireValueInList(['','solar','house','batteryPower','batterySoc','gridImport','gridExport'],true).build();
  if(rows.length) sh.getRange(2,2,rows.length,1).setDataValidation(rule);
  return 'Entity Discovery created with '+rows.length+' candidates. Put each required role in column B, then run saveEntityMappingFromDiscovery().';
}

function saveEntityMappingFromDiscovery(){
  const sh=ss_().getSheetByName('Entity Discovery');
  if(!sh||sh.getLastRow()<2) throw new Error('Run discoverSigenergyEntities() first.');
  const vals=sh.getRange(2,1,sh.getLastRow()-1,8).getValues();
  const props=PropertiesService.getScriptProperties();
  const found={};
  vals.forEach(r=>{const role=String(r[1]||'').trim(),entity=String(r[2]||'').trim();if(ROLES.includes(role)&&entity){props.setProperty('ENTITY_'+role.toUpperCase(),entity);found[role]=entity;}});
  const missing=ROLES.filter(r=>!found[r]&&!props.getProperty('ENTITY_'+r.toUpperCase()));
  if(missing.length) throw new Error('Still missing roles: '+missing.join(', '));
  setup();
  return testSigenergyEntities();
}

function testSigenergyEntities(){
  const map=entityMap_();
  const states=haGet_('/api/states');
  const byId={}; states.forEach(s=>byId[s.entity_id]=s);
  const missing=ROLES.filter(r=>!byId[map[r]]);
  if(missing.length) throw new Error('Configured entities not found: '+missing.map(r=>r+'='+map[r]).join(', '));
  return 'All six Sigenergy entities found. Current values: '+ROLES.map(r=>r+'='+byId[map[r]].state+(byId[map[r]].attributes.unit_of_measurement||'')).join(', ');
}

function pollLiveSource(){
  const map=entityMap_();
  if(ROLES.some(r=>!map[r])) return;
  const water=waterEntityMap_();
  const byId=haStates_(ROLES.map(r=>map[r]).concat(Object.values(water)));
  if(ROLES.every(r=>!byId[map[r]])) throw new Error('Home Assistant returned none of the configured Sigenergy entities');
  const now=new Date();
  const sample={timestamp:now.toISOString()};
  ROLES.forEach(r=>sample[r]=stateKw_(byId[map[r]],r==='batterySoc'));
  appendSample_(sample);
  rebuildTodayFromSamples_();
  // Water must never stop the energy recorder.
  try{recordWater_(byId,water);}catch(err){console.warn('Water recording skipped: '+(err&&err.message||err));}
}

function startHistoricSigenergyImport(){
  testSigenergyEntities();
  const props=PropertiesService.getScriptProperties();
  props.setProperty('HISTORY_CURSOR',props.getProperty('SIGENERGY_START_DATE')||HI.sigenergyStartDate);
  props.setProperty('HISTORY_STATUS','Running');
  deleteTriggers_('importNextHistoricBatch');
  ScriptApp.newTrigger('importNextHistoricBatch').timeBased().everyMinutes(5).create();
  return importNextHistoricBatch();
}

function importNextHistoricBatch(){
  const props=PropertiesService.getScriptProperties();
  let cursor=props.getProperty('HISTORY_CURSOR')||props.getProperty('SIGENERGY_START_DATE')||HI.sigenergyStartDate;
  const today=dateKey_(new Date());
  if(cursor>today){props.setProperty('HISTORY_STATUS','Complete');deleteTriggers_('importNextHistoricBatch');return 'History import complete.';}
  let done=[];
  for(let i=0;i<HI.historyDaysPerRun&&cursor<=today;i++){
    importHistoricDay_(cursor);
    done.push(cursor);
    cursor=addDays_(cursor,1);
  }
  props.setProperty('HISTORY_CURSOR',cursor);
  props.setProperty('HISTORY_STATUS',cursor>today?'Complete':'Running');
  if(cursor>today) deleteTriggers_('importNextHistoricBatch');
  return 'Imported '+done.join(', ')+'. Next: '+cursor;
}

function importHistoricDay_(date){
  const map=entityMap_();
  const start=new Date(date+'T00:00:00+10:00');
  const end=new Date(addDays_(date,1)+'T00:00:00+10:00');
  const ids=ROLES.map(r=>map[r]).join(',');
  const path='/api/history/period/'+encodeURIComponent(start.toISOString())+'?filter_entity_id='+encodeURIComponent(ids)+'&end_time='+encodeURIComponent(end.toISOString())+'&minimal_response&no_attributes';
  const histories=haGet_(path);
  const byEntity={}; histories.forEach(series=>{if(series&&series[0]&&series[0].entity_id)byEntity[series[0].entity_id]=series;});
  const quality=ROLES.every(r=>byEntity[map[r]]&&byEntity[map[r]].length)?'exact from HA recorder':'partial from HA recorder';
  const row=integrateDay_(date,start,end,map,byEntity);
  row.source='Sigenergy via Home Assistant'; row.dataQuality=quality; row.updatedAt=new Date().toISOString();
  writeDaily_(row);
}

function integrateDay_(date,start,end,map,byEntity){
  const step=HI.historyStepMinutes*60000;
  const series={};
  ROLES.forEach(r=>series[r]=normaliseSeries_(byEntity[map[r]]||[],r==='batterySoc'));
  const idx={};ROLES.forEach(r=>idx[r]=0);
  const totals=blankDaily_(date);
  for(let t=start.getTime();t<end.getTime();t+=step){
    const vals={};ROLES.forEach(r=>vals[r]=valueAt_(series[r],idx,r,t));
    const hours=Math.min(step,end.getTime()-t)/3600000;
    accumulate_(totals,vals,new Date(t),hours);
  }
  finishCosts_(totals);
  return totals;
}

function rebuildTodayFromSamples_(){
  const date=dateKey_(new Date());
  const sh=ss_().getSheetByName('Samples');
  if(sh.getLastRow()<2)return;
  // Only today's rows are needed, and they are at the end of the sheet.
  const span=Math.ceil(1440/Math.max(1,HI.pollMinutes))+120;
  const first=Math.max(2,sh.getLastRow()-span+1);
  const rows=sh.getRange(first,1,sh.getLastRow()-first+1,SAMPLE_HEADERS.length).getValues().map(r=>objectFromRow_(SAMPLE_HEADERS,r)).filter(r=>dateKey_(new Date(r.timestamp))===date);
  const out=blankDaily_(date);
  for(let i=1;i<rows.length;i++){
    const prev=rows[i-1],cur=rows[i];
    const hours=Math.max(0,Math.min((new Date(cur.timestamp)-new Date(prev.timestamp))/3600000,0.1));
    accumulate_(out,prev,new Date(prev.timestamp),hours);
  }
  finishCosts_(out);out.source='Shared live recorder';out.dataQuality='live accumulated';out.updatedAt=new Date().toISOString();writeDaily_(out);
}

function accumulate_(row,v,stamp,hours){
  const solar=Math.max(0,+v.solar||0),house=Math.max(0,+v.house||0),imp=Math.max(0,+v.gridImport||0),exp=Math.max(0,+v.gridExport||0),bp=+v.batteryPower||0;
  const positiveCharge=(PropertiesService.getScriptProperties().getProperty('BATTERY_POSITIVE_IS_CHARGE')||'true')!=='false';
  const charge=Math.max(0,positiveCharge?bp:-bp),discharge=Math.max(0,positiveCharge?-bp:bp);
  const solarHouse=Math.min(solar,house),remainingHouse=Math.max(0,house-solarHouse),batteryHouse=Math.min(discharge,remainingHouse),gridHouse=Math.min(imp,Math.max(0,remainingHouse-batteryHouse));
  const surplus=Math.max(0,solar-solarHouse),solarBattery=Math.min(charge,surplus),gridBattery=Math.max(0,charge-solarBattery),solarGrid=Math.min(exp,Math.max(0,surplus-solarBattery));
  row.solarKwh+=solar*hours;row.loadKwh+=house*hours;row.importKwh+=imp*hours;row.exportKwh+=exp*hours;row.batteryChargeKwh+=charge*hours;row.batteryDischargeKwh+=discharge*hours;
  row.solarHouse+=solarHouse*hours;row.solarBattery+=solarBattery*hours;row.solarGrid+=solarGrid*hours;row.gridHouse+=gridHouse*hours;row.gridBattery+=gridBattery*hours;row.batteryHouse+=batteryHouse*hours;
  const hour=Number(Utilities.formatDate(stamp,HI.timezone,'H'));if(hour>=HI.freeStartHour&&hour<HI.freeEndHour)row.freeImportKwh+=imp*hours;else row.paidImportKwh+=imp*hours;
}
function finishCosts_(r){r.electricitySupply=HI.dailySupplyCharge;r.paidEnergyCost=r.paidImportKwh*HI.importRate;r.exportCredit=r.exportKwh*HI.feedInRate;r.electricityTotal=r.electricitySupply+r.paidEnergyCost-r.exportCredit;}

function doGet(e){
  try{
    const action=(e&&e.parameter&&e.parameter.action)||'latest';
    let out;
    if(action==='day')out={ok:true,shared:true,day:readDaily_(e.parameter.date||dateKey_(new Date()))};
    else if(action==='samples')out={ok:true,shared:true,date:e.parameter.date||dateKey_(new Date()),samples:readSamplesForDate_(e.parameter.date||dateKey_(new Date()))};
    else if(action==='range')out={ok:true,shared:true,rows:readDailyRange_(e.parameter.start,e.parameter.end)};
    else if(action==='water')out=waterStatus_();
    else if(action==='meterReadings')out=getMeterReadings_();
    else if(action==='saveMeterReading')out=saveMeterReading_(parsePayload_(e));
    else if(action==='deleteMeterReading')out=deleteMeterReading_(parsePayload_(e));
    else if(action==='status')out={ok:true,shared:true,status:backendStatus_()};
    else if(action==='cockpit')out=cockpitStatus_();
    else if(action==='control')out=cockpitControl_(parsePayload_(e));
    else if(action==='askLearned')out=askLearned_();
    else if(action==='askClaude')out=askClaude_(parsePayload_(e));
    else if(action==='askForget')out=askForget_(parsePayload_(e));
    else {const latest=latestSample_();out={ok:true,shared:true,serverTime:new Date().toISOString(),data:latest?samplePayload_(latest):{},today:readDaily_(dateKey_(new Date()))};}
    return json_(out,e&&e.parameter&&e.parameter.callback);
  }catch(err){return json_({ok:false,error:String(err&&err.message||err)},e&&e.parameter&&e.parameter.callback);}
}

function parsePayload_(e){
  const raw=e&&e.parameter&&e.parameter.payload;
  if(!raw)return{};
  try{return JSON.parse(raw);}catch(err){throw new Error('Invalid request payload');}
}

function meterSheet_(){return ensureSheet_(ss_(),'Meter Readings',METER_HEADERS);}

function getMeterReadings_(){
  const sh=meterSheet_();
  if(sh.getLastRow()<2)return{ok:true,shared:true,readings:[]};
  const rows=sh.getRange(2,1,sh.getLastRow()-1,METER_HEADERS.length).getValues().filter(r=>r[0]).map(r=>{
    const item=objectFromRow_(METER_HEADERS,r);
    item.date=item.date instanceof Date?item.date.toISOString():String(item.date||'');
    item.updatedAt=item.updatedAt instanceof Date?item.updatedAt.toISOString():String(item.updatedAt||'');
    item.value=Number(item.value);
    return item;
  });
  rows.sort((a,b)=>String(a.date).localeCompare(String(b.date)));
  return{ok:true,shared:true,readings:rows};
}

function saveMeterReading_(row){
  if(!row||!row.id||!['gas','water'].includes(String(row.kind))||!row.date||!Number.isFinite(Number(row.value))||Number(row.value)<0)throw new Error('Invalid meter reading');
  const stamp=new Date(row.date);if(isNaN(stamp))throw new Error('Invalid meter reading date');
  const lock=LockService.getScriptLock();lock.waitLock(10000);
  try{
    const sh=meterSheet_(),ids=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,1).getDisplayValues().flat():[],index=ids.indexOf(String(row.id));
    const clean={id:String(row.id),kind:String(row.kind),date:stamp.toISOString(),value:Number(row.value),source:String(row.source||'manual'),notes:String(row.notes||''),imageUrl:String(row.imageUrl||''),updatedAt:new Date().toISOString()};
    const values=METER_HEADERS.map(h=>clean[h]||'');
    if(index>=0)sh.getRange(index+2,1,1,values.length).setValues([values]);else sh.appendRow(values);
    return{ok:true,shared:true,reading:clean};
  }finally{lock.releaseLock();}
}

function deleteMeterReading_(row){
  if(!row||!row.id)throw new Error('A meter reading id is required');
  const lock=LockService.getScriptLock();lock.waitLock(10000);
  try{
    const sh=meterSheet_(),ids=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,1).getDisplayValues().flat():[],index=ids.indexOf(String(row.id));
    if(index>=0)sh.deleteRow(index+2);
    return{ok:true,shared:true,deleted:index>=0,id:String(row.id)};
  }finally{lock.releaseLock();}
}

function readDailyRange_(start,end){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(start||'')||!/^\d{4}-\d{2}-\d{2}$/.test(end||'')||start>end)throw new Error('Invalid date range');
  const sh=ss_().getSheetByName('Daily');if(!sh||sh.getLastRow()<2)return[];
  return sh.getRange(2,1,sh.getLastRow()-1,DAILY_HEADERS.length).getValues().reduce((out,r)=>{
    const date=sheetDateKey_(r[0]);if(date<start||date>end)return out;
    const row=normaliseDaily_(objectFromRow_(DAILY_HEADERS,r));row.date=date;out.push(row);return out;
  },[]);
}

function backendStatus_(){const p=PropertiesService.getScriptProperties(),sh=ss_().getSheetByName('Daily');return {historyStatus:p.getProperty('HISTORY_STATUS')||'Not started',historyCursor:p.getProperty('HISTORY_CURSOR')||'',dailyRecords:Math.max(0,sh.getLastRow()-1),spreadsheetUrl:ss_().getUrl()};}
function cockpitConfig_(){const p=PropertiesService.getScriptProperties(),parse=(key,fallback)=>{try{return JSON.parse(p.getProperty(key)||JSON.stringify(fallback));}catch(e){return fallback;}};return {controls:parse('COCKPIT_CONTROLS',[]),infrastructure:parse('COCKPIT_INFRASTRUCTURE',{})};}
function cockpitStatus_(){
  const config=cockpitConfig_(),states=haGet_('/api/states'),byId={};states.forEach(s=>byId[s.entity_id]=s);
  let ha={entities:states.length,version:''};try{ha.version=String(haGet_('/api/config').version||'');}catch(e){}
  const controls=config.controls.filter(c=>c&&c.id&&c.entity&&['toggle','mode'].includes(c.kind)).map(c=>{const s=byId[c.entity],state=s?String(s.state):'unavailable',modes=Array.isArray(c.modes)?c.modes:[];let nextCommand={type:'toggle'};if(c.kind==='mode'&&modes.length){const i=Math.max(0,modes.indexOf(state));nextCommand={type:'mode',value:modes[(i+1)%modes.length]};}return {id:String(c.id),name:String(c.name||((s&&s.attributes&&s.attributes.friendly_name)||c.entity)),domain:String(c.entity).split('.')[0],kind:c.kind,state:state,nextCommand:nextCommand,nextLabel:nextCommand.type==='mode'?'set '+nextCommand.value:'toggle'};});
  const infrastructure={};['internet','network'].forEach(key=>{const id=config.infrastructure[key],s=id&&byId[id];if(s)infrastructure[key]={name:String((s.attributes||{}).friendly_name||id),value:String(s.state)+(s.attributes&&s.attributes.unit_of_measurement?' '+s.attributes.unit_of_measurement:'')};});
  const find=(terms)=>{const hit=states.find(s=>{const a=s.attributes||{},t=(s.entity_id+' '+(a.friendly_name||'')).toLowerCase();return terms.every(term=>t.includes(term));});if(!hit)return null;const a=hit.attributes||{};return {entity:hit.entity_id,name:String(a.friendly_name||hit.entity_id),state:String(hit.state),unit:String(a.unit_of_measurement||''),attributes:a};};
  const telemetry={
    heatPump:find(['rinnai','heat pump'])||find(['rinnai']),
    heatPumpTemperature:find(['rinnai','temperature'])||find(['heat pump','temperature']),
    speedDownload:find(['speedtest','download']),speedPing:find(['speedtest','ping']),
    moonPhase:find(['moon','phase']),moonAge:find(['moon','age']),moonAltitude:find(['moon','altitude']),moonAzimuth:find(['moon','azimuth']),moonDistance:find(['moon','distance']),moonIllumination:find(['moon','illumination','fraction'])||find(['moon','illumination']),moonRise:find(['moon','rise']),moonNext:find(['next','moon','phase'])
  };
  return {ok:true,shared:true,ha:ha,status:backendStatus_(),infrastructure:infrastructure,controls:controls,telemetry:telemetry};
}
function cockpitControl_(payload){
  const config=cockpitConfig_(),control=config.controls.find(c=>String(c.id)===String(payload&&payload.id));if(!control)throw new Error('Control is not allow-listed');
  const domain=String(control.entity||'').split('.')[0],command=payload&&payload.command||{};if(!['switch','light','input_boolean','climate'].includes(domain))throw new Error('Entity domain is not permitted');
  if(control.kind==='toggle'){if(!['switch','light','input_boolean'].includes(domain))throw new Error('Toggle is not permitted for this entity');haPost_('/api/services/'+domain+'/toggle',{entity_id:control.entity});}
  else if(control.kind==='mode'){if(domain!=='climate'||command.type!=='mode'||!Array.isArray(control.modes)||!control.modes.includes(command.value))throw new Error('Climate mode is not allow-listed');haPost_('/api/services/climate/set_hvac_mode',{entity_id:control.entity,hvac_mode:command.value});}
  else throw new Error('Unsupported control type');
  const state=haGet_('/api/states/'+encodeURIComponent(control.entity));return {ok:true,shared:true,id:control.id,state:String(state.state||'sent')};
}

/* ========================================================================
   YARRA VALLEY WATER (Home Assistant "yvw" integration)
   The integration reports yesterday's usage the following morning. Each new
   "Last full day usage" value is written once to the Water sheet.
   Entities are found automatically by name; run discoverWaterEntities() to
   check or refresh them.
   ======================================================================== */

const WATER_ROLES={
  daily:{property:'WATER_ENTITY_DAILY',name:'last full day usage'},
  hourly:{property:'WATER_ENTITY_HOURLY',name:'latest hourly usage'},
  lastReading:{property:'WATER_ENTITY_LAST_READING',name:'last reading'}
};

function waterEntityMap_(){
  const p=PropertiesService.getScriptProperties(),o={};
  Object.keys(WATER_ROLES).forEach(k=>{const id=p.getProperty(WATER_ROLES[k].property);if(id)o[k]=id;});
  if(o.daily)return o;
  // Not configured yet: look for the entities at most once an hour (the full state list is large).
  const last=Number(p.getProperty('WATER_DISCOVERY_AT')||0);
  if(Date.now()-last<3600000)return o;
  p.setProperty('WATER_DISCOVERY_AT',String(Date.now()));
  try{return discoverWaterEntities_();}catch(err){console.warn('Water discovery failed: '+(err&&err.message||err));return o;}
}

function discoverWaterEntities_(){
  const states=haGet_('/api/states'),p=PropertiesService.getScriptProperties();
  const name=s=>String((s.attributes||{}).friendly_name||'').toLowerCase();
  const daily=states.find(s=>name(s).endsWith(WATER_ROLES.daily.name)&&/^l$/i.test(String((s.attributes||{}).unit_of_measurement||'')));
  if(!daily)return {};
  // The other sensors share the daily sensor's name prefix (the property address).
  const prefix=name(daily).slice(0,-WATER_ROLES.daily.name.length).trim();
  const found={daily:daily.entity_id};
  ['hourly','lastReading'].forEach(k=>{const hit=states.find(s=>name(s).startsWith(prefix)&&name(s).endsWith(WATER_ROLES[k].name));if(hit)found[k]=hit.entity_id;});
  Object.keys(found).forEach(k=>p.setProperty(WATER_ROLES[k].property,found[k]));
  return found;
}

/** Run from the editor to find (or re-find) the Yarra Valley Water sensors. */
function discoverWaterEntities(){
  const p=PropertiesService.getScriptProperties();
  Object.keys(WATER_ROLES).forEach(k=>p.deleteProperty(WATER_ROLES[k].property));
  const found=discoverWaterEntities_();
  if(!found.daily)throw new Error('No Yarra Valley Water "Last full day usage" sensor (in litres) was found in Home Assistant.');
  return 'Water sensors: '+JSON.stringify(found);
}

function recordWater_(byId,water){
  if(!water||!water.daily)return;
  const daily=byId[water.daily];if(!daily)return;
  const litres=Number(daily.state);if(!Number.isFinite(litres))return;
  const hourly=water.hourly&&byId[water.hourly],lastReading=water.lastReading&&byId[water.lastReading];
  const date=waterDayFor_(daily,lastReading);
  const p=PropertiesService.getScriptProperties();
  p.setProperty('WATER_LATEST',JSON.stringify({
    date:date,litres:litres,
    hourlyLitres:hourly&&Number.isFinite(Number(hourly.state))?Number(hourly.state):null,
    lastReading:lastReading?String(lastReading.state):'',
    checkedAt:new Date().toISOString()
  }));
  const key=date+'|'+litres;
  if(p.getProperty('WATER_LAST_WRITTEN')===key)return;
  writeWaterDay_({date:date,litres:litres,source:'Yarra Valley Water via Home Assistant',updatedAt:new Date().toISOString()});
  p.setProperty('WATER_LAST_WRITTEN',key);
}

/**
 * Which day the "Last full day usage" value belongs to. Prefer a date attribute if the
 * integration provides one; otherwise the day of the meter's last reading (an hour back,
 * so a midnight end-of-day stamp counts as the day before). Never today, which is not complete.
 */
function waterDayFor_(daily,lastReading){
  const a=daily.attributes||{},today=dateKey_(new Date());
  let date='';
  for(const k of ['date','day','usage_date','period_start','start']){
    const v=a[k];if(!v)continue;
    const s=String(v);date=/^\d{4}-\d{2}-\d{2}$/.test(s)?s:(isNaN(new Date(s))?'':dateKey_(new Date(s)));
    if(date)break;
  }
  if(!date&&lastReading){const t=new Date(lastReading.state);if(!isNaN(t))date=dateKey_(new Date(t.getTime()-3600000));}
  if(!date){const changed=new Date(daily.last_changed||daily.last_updated);date=addDays_(isNaN(changed)?today:dateKey_(changed),-1);}
  return date>=today?addDays_(today,-1):date;
}

function waterSheet_(){return ensureSheet_(ss_(),'Water',WATER_HEADERS);}

function writeWaterDay_(r){
  const sh=waterSheet_(),dates=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,1).getDisplayValues().flat():[],i=dates.indexOf(r.date),row=WATER_HEADERS.map(h=>r[h]??'');
  if(i>=0)sh.getRange(i+2,1,1,row.length).setValues([row]);else sh.appendRow(row);
}

function waterStatus_(){
  const sh=waterSheet_(),p=PropertiesService.getScriptProperties();
  const days=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,WATER_HEADERS.length).getValues().map(r=>({date:sheetDateKey_(r[0]),litres:Number(r[1])||0})).filter(d=>/^\d{4}-\d{2}-\d{2}$/.test(d.date)):[];
  days.sort((a,b)=>a.date.localeCompare(b.date));
  let latest=null;try{latest=JSON.parse(p.getProperty('WATER_LATEST')||'null');}catch(e){}
  return {ok:true,shared:true,configured:Boolean(p.getProperty('WATER_ENTITY_DAILY')),days:days.slice(-400),latest:latest};
}

/* ======================================================================== */

function samplePayload_(s){const item=v=>({available:Number.isFinite(+v),value:Number(v)});return {solar:item(s.solar),house:item(s.house),batteryPower:item(s.batteryPower),batterySoc:item(s.batterySoc),gridImport:item(s.gridImport),gridExport:item(s.gridExport)};}
function appendSample_(s){const sh=ss_().getSheetByName('Samples');sh.appendRow(SAMPLE_HEADERS.map(h=>s[h]??''));trimSamples_(sh);}
function latestSample_(){const sh=ss_().getSheetByName('Samples');if(sh.getLastRow()<2)return null;return objectFromRow_(SAMPLE_HEADERS,sh.getRange(sh.getLastRow(),1,1,SAMPLE_HEADERS.length).getValues()[0]);}
function writeDaily_(r){const sh=ss_().getSheetByName('Daily'),dates=sh.getLastRow()>1?sh.getRange(2,1,sh.getLastRow()-1,1).getDisplayValues().flat():[],i=dates.indexOf(r.date),row=DAILY_HEADERS.map(h=>r[h]??'');if(i>=0)sh.getRange(i+2,1,1,row.length).setValues([row]);else sh.appendRow(row);}
function readDaily_(date){const sh=ss_().getSheetByName('Daily');if(sh.getLastRow()<2)return blankDaily_(date);const vals=sh.getRange(2,1,sh.getLastRow()-1,DAILY_HEADERS.length).getValues();for(const r of vals)if(sheetDateKey_(r[0])===date){const o=normaliseDaily_(objectFromRow_(DAILY_HEADERS,r));o.date=date;return o;}return blankDaily_(date);}
function sheetDateKey_(v){if(v instanceof Date&&!isNaN(v))return Utilities.formatDate(v,HI.timezone,'yyyy-MM-dd');const s=String(v||'').trim();if(/^\d{4}-\d{2}-\d{2}$/.test(s))return s;const d=new Date(v);return isNaN(d)?s:Utilities.formatDate(d,HI.timezone,'yyyy-MM-dd');}

/** Milliseconds for a Samples timestamp cell (ISO text or a Date). */
function sampleTime_(v){return v instanceof Date?v.getTime():new Date(v).getTime();}
/** First Samples row (>= 2) whose timestamp is at or after t. Samples are appended in time order. */
function firstSampleRowAtOrAfter_(sh,t){
  let lo=2,hi=sh.getLastRow()+1;
  while(lo<hi){const mid=Math.floor((lo+hi)/2);if(sampleTime_(sh.getRange(mid,1).getValue())<t)lo=mid+1;else hi=mid;}
  return lo;
}
function dayStartMs_(date){return Utilities.parseDate(date+' 00:00:00',HI.timezone,'yyyy-MM-dd HH:mm:ss').getTime();}

function readSamplesForDate_(date){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date||''))throw new Error('Invalid date');
  const sh=ss_().getSheetByName('Samples');if(!sh||sh.getLastRow()<2)return[];
  const first=firstSampleRowAtOrAfter_(sh,dayStartMs_(date)),end=firstSampleRowAtOrAfter_(sh,dayStartMs_(addDays_(date,1)));
  if(end<=first)return[];
  const vals=sh.getRange(first,1,end-first,SAMPLE_HEADERS.length).getValues(),out=[];
  for(const r of vals){if(sheetDateKey_(r[0])!==date)continue;const o=objectFromRow_(SAMPLE_HEADERS,r);o.timestamp=o.timestamp instanceof Date?o.timestamp.toISOString():String(o.timestamp||'');SAMPLE_HEADERS.slice(1).forEach(h=>o[h]=Number(o[h])||0);out.push(o);}
  return out;
}
function blankDaily_(date){const r={date};DAILY_HEADERS.forEach(h=>{if(!['date','source','dataQuality','updatedAt'].includes(h))r[h]=0;});r.source='';r.dataQuality='';r.updatedAt='';return r;}
function normaliseDaily_(r){DAILY_HEADERS.forEach(h=>{if(!['date','source','dataQuality','updatedAt'].includes(h))r[h]=Number(r[h])||0;});r.date=String(r.date||'');return r;}
function entityMap_(){const p=PropertiesService.getScriptProperties(),o={};ROLES.forEach(r=>o[r]=p.getProperty('ENTITY_'+r.toUpperCase())||'');return o;}
function suggestRole_(s){const a=s.attributes||{},t=(s.entity_id+' '+(a.friendly_name||'')).toLowerCase();if((a.unit_of_measurement||'')==='%')return 'batterySoc';if(t.includes('pv')||t.includes('solar'))return 'solar';if(t.includes('load')||t.includes('consumption'))return 'house';if(t.includes('battery'))return 'batteryPower';if(t.includes('export')||t.includes('feed'))return 'gridExport';if(t.includes('import')||t.includes('grid'))return 'gridImport';return '';}
function stateKw_(s,isPercent){if(!s)return NaN;let v=Number(s.state);if(!Number.isFinite(v))return NaN;if(isPercent)return v;const u=String((s.attributes||{}).unit_of_measurement||'').toLowerCase();if(u==='w')v/=1000;return v;}
function normaliseSeries_(arr,isPercent){return arr.map(x=>({t:new Date(x.last_changed||x.last_updated).getTime(),v:stateKw_(x,isPercent)})).filter(x=>Number.isFinite(x.t)&&Number.isFinite(x.v)).sort((a,b)=>a.t-b.t);}
function valueAt_(series,idx,role,t){let i=idx[role]||0;while(i+1<series.length&&series[i+1].t<=t)i++;idx[role]=i;return series.length&&series[i].t<=t?series[i].v:0;}
function haGet_(path){const p=PropertiesService.getScriptProperties(),base=p.getProperty('HA_BASE_URL'),token=p.getProperty('HA_TOKEN');if(!base||!token)throw new Error('Home Assistant is not configured. Run configureHomeAssistant().');const r=UrlFetchApp.fetch(base+path,{headers:{Authorization:'Bearer '+token},muteHttpExceptions:true,followRedirects:true});if(r.getResponseCode()!==200)throw new Error('Home Assistant HTTP '+r.getResponseCode()+': '+r.getContentText().slice(0,300));return JSON.parse(r.getContentText());}
/** States for just the given entity ids, fetched in parallel. Missing entities are left out. */
function haStates_(ids){
  const p=PropertiesService.getScriptProperties(),base=p.getProperty('HA_BASE_URL'),token=p.getProperty('HA_TOKEN');
  if(!base||!token)throw new Error('Home Assistant is not configured. Run configureHomeAssistant().');
  const unique=ids.filter((id,i)=>id&&ids.indexOf(id)===i);
  const responses=UrlFetchApp.fetchAll(unique.map(id=>({url:base+'/api/states/'+encodeURIComponent(id),headers:{Authorization:'Bearer '+token},muteHttpExceptions:true,followRedirects:true})));
  const byId={};
  responses.forEach((r,i)=>{const code=r.getResponseCode();if(code===200)byId[unique[i]]=JSON.parse(r.getContentText());else if(code!==404)throw new Error('Home Assistant HTTP '+code+' for '+unique[i]+': '+r.getContentText().slice(0,200));});
  return byId;
}
function haPost_(path,payload){const p=PropertiesService.getScriptProperties(),base=p.getProperty('HA_BASE_URL'),token=p.getProperty('HA_TOKEN');if(!base||!token)throw new Error('Home Assistant is not configured.');const r=UrlFetchApp.fetch(base+path,{method:'post',contentType:'application/json',payload:JSON.stringify(payload||{}),headers:{Authorization:'Bearer '+token},muteHttpExceptions:true,followRedirects:true});if(r.getResponseCode()<200||r.getResponseCode()>=300)throw new Error('Home Assistant HTTP '+r.getResponseCode()+': '+r.getContentText().slice(0,300));return JSON.parse(r.getContentText()||'[]');}
function ss_(){return SpreadsheetApp.openById(PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID'));}
function ensureSheet_(ss,name,headers){let sh=ss.getSheetByName(name)||ss.insertSheet(name);if(sh.getLastRow()===0)sh.getRange(1,1,1,headers.length).setValues([headers]).setFontWeight('bold');return sh;}
function objectFromRow_(headers,row){const o={};headers.forEach((h,i)=>o[h]=row[i]);return o;}
function dateKey_(d){return Utilities.formatDate(d,HI.timezone,'yyyy-MM-dd');}
function addDays_(date,n){const d=new Date(date+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return Utilities.formatDate(d,'UTC','yyyy-MM-dd');}
function replaceTrigger_(fn,minutes){deleteTriggers_(fn);ScriptApp.newTrigger(fn).timeBased().everyMinutes(minutes).create();}
function deleteTriggers_(fn){ScriptApp.getProjectTriggers().filter(t=>t.getHandlerFunction()===fn).forEach(t=>ScriptApp.deleteTrigger(t));}
/** Deletes samples older than the retention period. Normally reads a single cell. */
function trimSamples_(sh){
  if(sh.getLastRow()<3)return;
  const cutoff=Date.now()-HI.sampleRetentionDays*86400000;
  if(!(sampleTime_(sh.getRange(2,1).getValue())<cutoff))return;
  const count=firstSampleRowAtOrAfter_(sh,cutoff)-2;
  if(count>0)sh.deleteRows(2,Math.min(count,sh.getLastRow()-2));
}
function json_(o,callback){
  const json=JSON.stringify(o);
  const cb=String(callback||'').trim();
  if(cb&&/^[A-Za-z_$][0-9A-Za-z_$]*$/.test(cb)){
    return ContentService.createTextOutput(cb+'('+json+');').setMimeType(ContentService.MimeType.JAVASCRIPT);
  }
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

/* ========================================================================
   SIGENERGY CSV/XLSX-EXPORT BACKFILL
   The two supplied Sigenergy XLSX exports have been converted to CSV in the
   package. Upload those CSV files to the Drive folder created below, then run
   importSigenergyCsvBackfill(). Historical data is imported once; Home
   Assistant continues the live recorder afterwards.
   ======================================================================== */

function createSigenergyImportFolder(){
  const props=PropertiesService.getScriptProperties();
  let id=props.getProperty('SIGENERGY_IMPORT_FOLDER_ID');
  let folder;
  try{folder=id?DriveApp.getFolderById(id):null;}catch(e){folder=null;}
  if(!folder){
    folder=DriveApp.createFolder('Home Insights - Sigenergy Import');
    props.setProperty('SIGENERGY_IMPORT_FOLDER_ID',folder.getId());
  }
  Logger.log('Upload the two CSV files here: '+folder.getUrl());
  return folder.getUrl();
}

function importSigenergyCsvBackfill(){
  setup();
  deleteTriggers_('importNextHistoricBatch');
  const props=PropertiesService.getScriptProperties();
  props.setProperty('HISTORY_STATUS','CSV backfill');
  const folderId=props.getProperty('SIGENERGY_IMPORT_FOLDER_ID');
  if(!folderId) throw new Error('Run createSigenergyImportFolder() first, then upload the two CSV files from the package.');
  const folder=DriveApp.getFolderById(folderId);
  const files=folder.getFiles();
  const dailyRows=[];
  const intervalRows=[];
  const used=[];
  while(files.hasNext()){
    const file=files.next();
    if(!/\.csv$/i.test(file.getName())) continue;
    const rows=Utilities.parseCsv(file.getBlob().getDataAsString('UTF-8').replace(/^\uFEFF/,''));
    if(rows.length<2) continue;
    const headers=rows[0].map(v=>String(v).trim());
    if(headers.indexOf('Load Consumed Energy (kWh)')>=0){dailyRows.push.apply(dailyRows,rows.slice(1));used.push(file.getName());}
    else if(headers.indexOf('Load Consumed Power (kW)')>=0){intervalRows.push.apply(intervalRows,rows.slice(1));used.push(file.getName());}
  }
  if(!dailyRows.length&&!intervalRows.length) throw new Error('No recognised Sigenergy CSV files found in the import folder. Upload sigenergy-daily.csv and sigenergy-interval.csv.');

  removeFailedHaHistoryRows_();
  const intervalDays=buildIntervalDays_(intervalRows);
  const exactDays=buildExactDaily_(dailyRows);
  const allDates={};Object.keys(intervalDays).forEach(d=>allDates[d]=true);Object.keys(exactDays).forEach(d=>allDates[d]=true);
  const dates=Object.keys(allDates).sort();
  dates.forEach(date=>{
    const interval=intervalDays[date]||blankDaily_(date);
    const exact=exactDays[date];
    const out=interval;
    if(exact){
      out.solarKwh=exact.solarKwh;
      out.loadKwh=exact.loadKwh;
      out.importKwh=exact.importKwh;
      out.exportKwh=exact.exportKwh;
      out.batteryChargeKwh=exact.batteryChargeKwh;
      out.batteryDischargeKwh=exact.batteryDischargeKwh;
      // Preserve the exact daily grid total while retaining the free-window split
      // calculated from interval data.
      const split=out.freeImportKwh+out.paidImportKwh;
      if(split>0){const scale=out.importKwh/split;out.freeImportKwh*=scale;out.paidImportKwh*=scale;}
      else {out.freeImportKwh=0;out.paidImportKwh=out.importKwh;}
    }
    finishCosts_(out);
    out.source=exact&&intervalDays[date]?'Sigenergy export: exact daily totals + interval Sankey':exact?'Sigenergy export: daily totals':'Sigenergy export: interval data';
    out.dataQuality=exact&&intervalDays[date]?'exact totals; Sankey reconstructed from 5-minute power data':exact?'exact daily totals; no interval Sankey':'reconstructed from interval power data';
    out.updatedAt=new Date().toISOString();
    writeDaily_(out);
  });
  sortDailySheet_();
  const log=ensureSheet_(ss_(),'Import Log',['importedAt','files','dailyRows','intervalRows','firstDate','lastDate','daysWritten']);
  log.appendRow([new Date(),used.join(', '),dailyRows.length,intervalRows.length,dates[0]||'',dates[dates.length-1]||'',dates.length]);
  props.setProperty('HISTORY_STATUS','CSV backfill complete');
  props.setProperty('HISTORY_CURSOR',dates.length?dates[dates.length-1]:'');
  return 'Imported '+dates.length+' days from '+used.join(', ')+'. Coverage: '+(dates[0]||'none')+' to '+(dates[dates.length-1]||'none')+'.';
}

function buildExactDaily_(rows){
  const out={};
  rows.forEach(r=>{
    const date=String(r[0]||'').trim();if(!/^\d{4}-\d{2}-\d{2}$/.test(date))return;
    out[date]={
      date:date,
      loadKwh:csvNum_(r[1]),
      batteryChargeKwh:csvNum_(r[2]),
      batteryDischargeKwh:csvNum_(r[3]),
      importKwh:csvNum_(r[4]),
      exportKwh:csvNum_(r[5]),
      solarKwh:csvNum_(r[6])
    };
  });
  return out;
}

function buildIntervalDays_(rows){
  const points=[];
  rows.forEach(r=>{
    const stamp=parseSigenergyStamp_(r[0]);if(!stamp)return;
    points.push({
      stamp:stamp,
      date:String(r[0]).slice(0,10),
      house:Math.max(0,csvNum_(r[1])),
      battery:csvNum_(r[2]),
      grid:csvNum_(r[3]),
      solar:Math.max(0,csvNum_(r[4]))
    });
  });
  points.sort((a,b)=>a.stamp-b.stamp);
  const out={};
  for(let i=0;i<points.length;i++){
    const p=points[i];
    if(!out[p.date])out[p.date]=blankDaily_(p.date);
    let minutes=5;
    if(i+1<points.length&&points[i+1].date===p.date){minutes=(points[i+1].stamp-p.stamp)/60000;}
    if(!(minutes>0&&minutes<=15))minutes=5;
    accumulateSignedSigenergy_(out[p.date],p,minutes/60);
  }
  return out;
}

function accumulateSignedSigenergy_(row,p,hours){
  // Sigenergy export convention verified from the supplied files:
  // battery > 0 = battery discharging to the house; battery < 0 = charging
  // grid > 0 = import; grid < 0 = export
  const solar=p.solar,house=p.house;
  const discharge=Math.max(0,p.battery),charge=Math.max(0,-p.battery);
  const imp=Math.max(0,p.grid),exp=Math.max(0,-p.grid);
  const solarHouse=Math.min(solar,house);
  const remainingHouse=Math.max(0,house-solarHouse);
  const batteryHouse=Math.min(discharge,remainingHouse);
  const gridHouse=Math.min(imp,Math.max(0,remainingHouse-batteryHouse));
  const surplus=Math.max(0,solar-solarHouse);
  const solarBattery=Math.min(charge,surplus);
  const gridBattery=Math.max(0,charge-solarBattery);
  const solarGrid=Math.min(exp,Math.max(0,surplus-solarBattery));
  row.solarKwh+=solar*hours;
  row.loadKwh+=house*hours;
  row.importKwh+=imp*hours;
  row.exportKwh+=exp*hours;
  row.batteryChargeKwh+=charge*hours;
  row.batteryDischargeKwh+=discharge*hours;
  row.solarHouse+=solarHouse*hours;
  row.solarBattery+=solarBattery*hours;
  row.solarGrid+=solarGrid*hours;
  row.gridHouse+=gridHouse*hours;
  row.gridBattery+=gridBattery*hours;
  row.batteryHouse+=batteryHouse*hours;
  const hour=Number(Utilities.formatDate(p.stamp,HI.timezone,'H'));
  if(hour>=HI.freeStartHour&&hour<HI.freeEndHour)row.freeImportKwh+=imp*hours;else row.paidImportKwh+=imp*hours;
}

function removeFailedHaHistoryRows_(){
  const sh=ss_().getSheetByName('Daily');if(!sh||sh.getLastRow()<2)return;
  const values=sh.getRange(2,1,sh.getLastRow()-1,DAILY_HEADERS.length).getValues();
  const keep=values.filter(r=>{
    const source=String(r[DAILY_HEADERS.indexOf('source')]||'');
    const numeric=r.slice(1,15).reduce((s,v)=>s+Math.abs(Number(v)||0),0);
    return !(source.indexOf('Home Assistant')>=0&&numeric===0);
  });
  sh.getRange(2,1,sh.getMaxRows()-1,DAILY_HEADERS.length).clearContent();
  if(keep.length)sh.getRange(2,1,keep.length,DAILY_HEADERS.length).setValues(keep);
}

function sortDailySheet_(){
  const sh=ss_().getSheetByName('Daily');if(sh&&sh.getLastRow()>2)sh.getRange(2,1,sh.getLastRow()-1,DAILY_HEADERS.length).sort({column:1,ascending:true});
}
function csvNum_(v){const n=Number(String(v==null?'':v).replace(/,/g,''));return Number.isFinite(n)?n:0;}
function parseSigenergyStamp_(v){
  const m=String(v||'').trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
  if(!m)return null;
  // Construct in the script timezone by parsing the local Sigenergy timestamp.
  return Utilities.parseDate(m[1]+'-'+m[2]+'-'+m[3]+' '+m[4]+':'+m[5]+':'+(m[6]||'00'),HI.timezone,'yyyy-MM-dd HH:mm:ss');
}
