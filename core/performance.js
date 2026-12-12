(() => {
  "use strict";
  const REPORT_CMD=0x05, REPORT_CONFIG=0x04, REPORT_CONFIG_LONG=0x06;
  const CMD_GET_CONFIG=0x11, CMD_DEBOUNCE=0x1a, REPORT_SIZE=520, DEFAULT_SIZE=131, MIN_SIZE=123, MAX_SIZE=167;
  const VIDS=new Set([0x258a,0x3794]), VENDOR_PAGE=0xff00, WAIT=20, LOD_OFFSET=129, LOD_EXTERNAL=0xff;
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  function transport(device){
    if(!device||!VIDS.has(device.vendorId))return null;
    const collections=(device.collections||[]).filter(c=>c.usagePage===VENDOR_PAGE);
    const ids=new Set(collections.flatMap(c=>(c.featureReports||[]).map(r=>r.reportId)));
    if(!ids.has(REPORT_CMD))return null;
    const reportId=ids.has(REPORT_CONFIG_LONG)?REPORT_CONFIG_LONG:ids.has(REPORT_CONFIG)?REPORT_CONFIG:null;
    return reportId===null?null:{reportId};
  }
  function assertReady(device){
    if(!device||!device.opened)throw new Error("The mouse HID interface is not connected.");
    const t=transport(device);if(!t)throw new Error("No supported SinoWealth configuration reports were found.");return t;
  }
  function normalize(view,reportId){
    const bytes=new Uint8Array(view.buffer,view.byteOffset,view.byteLength);
    let body;
    if(bytes[0]===reportId&&bytes[1]===CMD_GET_CONFIG)body=new Uint8Array(bytes);
    else if(bytes[0]===CMD_GET_CONFIG){body=new Uint8Array(bytes.length+1);body[0]=reportId;body.set(bytes,1);}
    else throw new Error("Unexpected configuration report from the mouse.");
    const configSize=body.length>=MIN_SIZE&&body.length<=MAX_SIZE?body.length:DEFAULT_SIZE;
    const raw=new Uint8Array(REPORT_SIZE);raw.set(body.subarray(0,REPORT_SIZE));return {raw,configSize,reportId};
  }
  async function read(device){
    const t=assertReady(device);
    await device.sendFeatureReport(REPORT_CMD,new Uint8Array([CMD_GET_CONFIG,0,0,0,0]));
    await wait(WAIT);
    const report=normalize(await device.receiveFeatureReport(t.reportId),t.reportId);
    const lod=report.raw[LOD_OFFSET];
    return {...report,lod,lodLocked:lod===LOD_EXTERNAL};
  }
  async function setDebounce(device,ms){
    assertReady(device);
    const allowed=[4,6,8,10,12,14,16];
    if(!allowed.includes(ms))throw new RangeError("Debounce must be between 4 and 16 ms in 2 ms steps.");
    await device.sendFeatureReport(REPORT_CMD,new Uint8Array([CMD_DEBOUNCE,ms/2,0,0,0]));
    await wait(WAIT);return true;
  }
  async function writeLiftOff(device,current,lod){
    const t=assertReady(device);
    if(current.reportId!==t.reportId)throw new Error("Configuration belongs to a different HID interface.");
    if(current.lodLocked)throw new Error("This firmware manages lift-off separately; its stored byte was left untouched.");
    if(lod!==1&&lod!==2)throw new RangeError("Lift-off must be 2 mm or 3 mm.");
    const out=new Uint8Array(current.raw);
    out[1]=CMD_GET_CONFIG;out[3]=(current.configSize-8)&255;out[LOD_OFFSET]=lod;
    await device.sendFeatureReport(t.reportId,out.subarray(1));await wait(WAIT);return true;
  }
  window.CoreHID=window.CoreHID||{};
  window.CoreHID.Performance=Object.freeze({isSupported:device=>Boolean(transport(device)),read,setDebounce,writeLiftOff});
})();
