(() => {
  "use strict";
  const REPORT_CMD=0x05, REPORT_CONFIG=0x04, REPORT_CONFIG_LONG=0x06;
  const CMD_GET_CONFIG=0x11, REPORT_SIZE=520, DEFAULT_SIZE=131, MIN_SIZE=123, MAX_SIZE=167;
  const VIDS=new Set([0x258a,0x3794]), VENDOR_PAGE=0xff00, WAIT=20;
  const C={command:1,writeLen:3,sensor:9,rate:10,count:11,disabled:12,values:13};
  const SENSORS={
    0x06:{name:"PMW3360",maxDpi:12000,offsetOne:true},
    0x08:{name:"PMW3212",maxDpi:7200,offsetOne:false},
    0x0e:{name:"PMW3327",maxDpi:10200,offsetOne:true},
    0x0f:{name:"PMW3389",maxDpi:16000,offsetOne:false}
  };
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  function transport(device){
    if(!device||!VIDS.has(device.vendorId)) return null;
    const collections=(device.collections||[]).filter(c=>c.usagePage===VENDOR_PAGE);
    const ids=new Set(collections.flatMap(c=>(c.featureReports||[]).map(r=>r.reportId)));
    if(!ids.has(REPORT_CMD)) return null;
    const reportId=ids.has(REPORT_CONFIG_LONG)?REPORT_CONFIG_LONG:ids.has(REPORT_CONFIG)?REPORT_CONFIG:null;
    return reportId===null?null:{reportId};
  }
  function assertReady(device){
    if(!device||!device.opened) throw new Error("The mouse HID interface is not connected.");
    const t=transport(device);
    if(!t) throw new Error("No supported SinoWealth configuration reports were found.");
    return t;
  }
  function normalize(view,reportId){
    const bytes=new Uint8Array(view.buffer,view.byteOffset,view.byteLength);
    let body;
    if(bytes[0]===reportId&&bytes[1]===CMD_GET_CONFIG) body=new Uint8Array(bytes);
    else if(bytes[0]===CMD_GET_CONFIG){body=new Uint8Array(bytes.length+1);body[0]=reportId;body.set(bytes,1);}
    else throw new Error("Unexpected configuration report from the mouse.");
    const configSize=body.length>=MIN_SIZE&&body.length<=MAX_SIZE?body.length:DEFAULT_SIZE;
    const raw=new Uint8Array(REPORT_SIZE);raw.set(body.subarray(0,REPORT_SIZE));
    return {raw,configSize,reportId};
  }
  function sensorInfo(id){
    const known=SENSORS[id];
    return known?{id,known:true,...known}:{id,known:false,name:"Unknown sensor",maxDpi:2000,offsetOne:false};
  }
  function rawToDpi(raw,sensor){return (raw+(sensor.offsetOne?1:0))*100;}
  function dpiToRaw(dpi,sensor){
    const value=Math.min(Math.max(Number(dpi)||100,100),sensor.maxDpi);
    return (Math.round(value/100)-(sensor.offsetOne?1:0))&255;
  }
  function decode(report){
    const raw=report.raw, sensor=sensorInfo(raw[C.sensor]), independent=(raw[C.rate]&0x80)!==0;
    const slots=[];
    for(let i=0;i<8;i++){
      const x=independent?raw[C.values+i*2]:raw[C.values+i];
      const y=independent?raw[C.values+i*2+1]:x;
      slots.push({enabled:(raw[C.disabled]&(1<<i))===0,x:rawToDpi(x,sensor),y:rawToDpi(y,sensor)});
    }
    const ordinal=(raw[C.count]>>4)&15;
    let activeSlot=slots.findIndex(s=>s.enabled), seen=0;
    for(let i=0;i<8;i++) if(slots[i].enabled&&++seen===ordinal){activeSlot=i;break;}
    return {raw:new Uint8Array(raw),configSize:report.configSize,reportId:report.reportId,sensor,xyIndependent:independent,slots,activeSlot:activeSlot<0?0:activeSlot};
  }
  function encode(current,changes){
    if(!current||!(current.raw instanceof Uint8Array)) throw new TypeError("Read DPI settings before applying changes.");
    const raw=new Uint8Array(current.raw), slots=changes.slots.map(s=>({...s}));
    if(slots.length!==8) throw new RangeError("Exactly eight DPI stages are required.");
    const sensor=current.sensor, independent=Boolean(changes.xyIndependent);
    let disabled=0, enabledCount=0, activeOrdinal=1, activeSlot=Number(changes.activeSlot)||0;
    for(let i=0;i<8;i++){
      const slot=slots[i];
      if(slot.enabled){enabledCount++;if(i===activeSlot)activeOrdinal=enabledCount;}
      else disabled|=1<<i;
    }
    if(!enabledCount) throw new RangeError("At least one DPI stage must remain enabled.");
    if(!slots[activeSlot]||!slots[activeSlot].enabled) throw new RangeError("The active DPI stage must be enabled.");
    raw[C.command]=CMD_GET_CONFIG;
    raw[C.writeLen]=(current.configSize-8)&255;
    raw[C.rate]=(raw[C.rate]&0x0f)|(independent?0x80:0);
    raw[C.count]=((activeOrdinal&15)<<4)|(enabledCount&15);
    raw[C.disabled]=disabled;
    raw.fill(0,C.values,C.values+16);
    for(let i=0;i<8;i++){
      const slot=slots[i];
      raw[C.values+i*(independent?2:1)]=dpiToRaw(slot.x,sensor);
      if(independent) raw[C.values+i*2+1]=dpiToRaw(slot.y,sensor);
    }
    return raw;
  }
  async function read(device){
    const t=assertReady(device);
    await device.sendFeatureReport(REPORT_CMD,new Uint8Array([CMD_GET_CONFIG,0,0,0,0]));
    await wait(WAIT);
    return decode(normalize(await device.receiveFeatureReport(t.reportId),t.reportId));
  }
  async function write(device,current,changes){
    const t=assertReady(device);
    if(current.reportId!==t.reportId) throw new Error("DPI configuration belongs to a different HID interface.");
    const output=encode(current,changes);
    await device.sendFeatureReport(t.reportId,output.subarray(1));
    await wait(WAIT);
    return true;
  }
  window.CoreHID=window.CoreHID||{};
  window.CoreHID.DPI=Object.freeze({isSupported:device=>Boolean(transport(device)),read,write,decode,encode});
})();