(() => {
  "use strict";
  const VIDS=new Set([0x258a,0x3794]), PAGE=0xff00, CMD_REPORT=0x05, CMD_BUTTONS=0x12, CMD_MACRO=0x30, BUTTON_BYTES=88, REPORT_SIZE=520, MAX_EVENTS=168;
  const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  function transport(device){
    if(!device||!VIDS.has(device.vendorId))return null;
    const vendor=(device.collections||[]).filter(c=>c.usagePage===PAGE);
    const ids=new Set(vendor.flatMap(c=>(c.featureReports||[]).map(r=>r.reportId)));
    if(!ids.has(CMD_REPORT))return null;
    const reportId=ids.has(0x06)?0x06:ids.has(0x04)?0x04:null;
    return reportId===null?null:{reportId};
  }
  function ready(device){if(!device||!device.opened)throw new Error("Mouse HID interface is not connected.");const t=transport(device);if(!t)throw new Error("Compatible vendor feature reports were not found.");return t;}
  function normalize(view,reportId,command){
    const bytes=new Uint8Array(view.buffer,view.byteOffset,view.byteLength),out=new Uint8Array(REPORT_SIZE);
    if(bytes[0]===reportId){out.set(bytes.subarray(0,REPORT_SIZE));}
    else if(bytes[0]===command){out[0]=reportId;out.set(bytes.subarray(0,REPORT_SIZE-1),1);}
    else throw new Error("Unexpected response from the mouse.");
    if(out[1]!==command)throw new Error("The mouse returned a different command response.");
    return out;
  }
  async function readRaw(device){
    const t=ready(device);
    await device.sendFeatureReport(CMD_REPORT,new Uint8Array([CMD_BUTTONS,0,0,0,0]));
    await sleep(20);
    return normalize(await device.receiveFeatureReport(t.reportId),t.reportId,CMD_BUTTONS);
  }
  function decodeAction(b){
    const [type,a,b2,c]=b;
    if(type===0x11)return {type:"mouse",bits:a};
    if(type===0x12)return {type:"scroll",dir:a===0xff?-1:1};
    if(type===0x21)return {type:"key",mods:a,key:b2};
    if(type===0x41)return {type:"dpi",mode:a<=2?a:0};
    if(type===0x70)return {type:"macro",bank:a,mode:b2,count:c};
    return {type:"disabled"};
  }
  async function read(device){
    const raw=await readRaw(device),actions=[];
    for(let i=0;i<6;i++){const at=8+i*4;actions.push(decodeAction(raw.subarray(at,at+4)));}
    return {raw,actions,reportId:raw[0]};
  }
  function encodeAction(a){
    if(a.type==="mouse")return [0x11,a.bits&255,0,0];
    if(a.type==="scroll")return [0x12,a.dir<0?255:1,0,0];
    if(a.type==="key")return [0x21,a.mods&15,a.key&255,0];
    if(a.type==="dpi")return [0x41,a.mode&255,0,0];
    if(a.type==="macro")return [0x70,a.bank&255,a.mode&255,Math.max(1,a.count&255)];
    return [0x50,1,0,0];
  }
  async function write(device,state,actions){
    const t=ready(device),out=new Uint8Array(state.raw);
    out[1]=CMD_BUTTONS;out[3]=(BUTTON_BYTES-8)&255;
    for(let i=0;i<6;i++)out.set(encodeAction(actions[i]||{type:"disabled"}),8+i*4);
    await device.sendFeatureReport(t.reportId,out.subarray(1));await sleep(25);
  }
  async function writeMacro(device,bank,events){
    const t=ready(device);
    if(!Number.isInteger(bank)||bank<0||bank>7)throw new RangeError("Macro bank must be between 0 and 7.");
    if(!Array.isArray(events)||!events.length||events.length>MAX_EVENTS)throw new RangeError("Macro must contain 1–168 events.");
    const out=new Uint8Array(REPORT_SIZE);out[0]=t.reportId;out[1]=CMD_MACRO;out[2]=2;out[8]=bank;out[10]=events.length;
    events.forEach((ev,i)=>{
      if(![1,5,6].includes(ev.kind)||!Number.isInteger(ev.code)||ev.code<0||ev.code>255||!Number.isInteger(ev.delay)||ev.delay<1||ev.delay>4095)throw new Error("Invalid macro event at position "+(i+1)+".");
      const delay=ev.delay,head=(ev.down?0:0x80)|((ev.kind&7)<<4)|((delay>>8)&15);
      out.set([head,delay&255,ev.code&255],11+i*3);
    });
    await device.sendFeatureReport(t.reportId,out.subarray(1));await sleep(25);
  }
  window.CoreHID=window.CoreHID||{};
  window.CoreHID.Buttons=Object.freeze({isSupported:device=>Boolean(transport(device)),read,write,writeMacro});
})();
