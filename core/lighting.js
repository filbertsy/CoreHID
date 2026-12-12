(() => {
  "use strict";

  // SinoWealth vendor protocol, adapted from MouseFlash's documented
  // implementation. All offsets include the report-ID byte.
  const REPORT_CMD = 0x05;
  const REPORT_CONFIG = 0x04;
  const REPORT_CONFIG_LONG = 0x06;
  const CMD_GET_CONFIG = 0x11;
  const REPORT_SIZE = 520;
  const CONFIG_SIZE_DEFAULT = 131;
  const CONFIG_SIZE_MIN = 123;
  const CONFIG_SIZE_MAX = 167;
  const VENDOR_IDS = new Set([0x258a, 0x3794]);
  const VENDOR_USAGE_PAGE = 0xff00;
  const SETTLE_MS = 20;

  const EFFECTS = [
    { id: 0, name: "Off", params: [], colors: 0 },
    { id: 1, name: "Glorious", params: ["speed", "direction"], colors: 0 },
    { id: 2, name: "Solid", params: ["brightness", "colors"], colors: 1 },
    { id: 3, name: "Breathing", params: ["speed", "colorCount", "colors"], colors: 7 },
    { id: 4, name: "Tail", params: ["speed", "brightness"], colors: 0 },
    { id: 5, name: "Seamless Breathing", params: ["speed"], colors: 0 },
    { id: 6, name: "Constant RGB", params: ["colors"], colors: 6 },
    { id: 7, name: "Rave", params: ["speed", "brightness", "colors"], colors: 2 },
    { id: 8, name: "Random", params: ["speed"], colors: 0 },
    { id: 9, name: "Wave", params: ["speed", "brightness"], colors: 0 },
    { id: 10, name: "Single Breathing", params: ["speed", "colors"], colors: 1 }
  ];

  const C = {
    command: 1, writeLen: 3, effect: 53,
    glorious: 54, gloriousDir: 55,
    solid: 56, solidColor: 57,
    breathing: 60, breathingCount: 61, breathingColors: 62,
    tail: 83, seamless: 84,
    constant: 85, constantColors: 86,
    rave: 116, raveColors: 117,
    random: 123, wave: 124,
    single: 125, singleColor: 126
  };

  const EFFECT_BYTES = {
    1: { mode: C.glorious, dir: C.gloriousDir },
    2: { mode: C.solid, colors: C.solidColor, count: 1 },
    3: { mode: C.breathing, colors: C.breathingColors, count: 7, countAt: C.breathingCount },
    4: { mode: C.tail },
    5: { mode: C.seamless },
    6: { mode: C.constant, colors: C.constantColors, count: 6 },
    7: { mode: C.rave, colors: C.raveColors, count: 2 },
    8: { mode: C.random },
    9: { mode: C.wave },
    10: { mode: C.single, colors: C.singleColor, count: 1 }
  };

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  function findTransport(device) {
    if (!device || !VENDOR_IDS.has(device.vendorId)) return null;

    // MouseFlash's implementation only requires a vendor-defined collection.
    // Chromium does not consistently expose every feature report descriptor
    // in that collection, so requiring reports 0x05 and 0x04 to appear together
    // (or even requiring report 0x05 to be listed) incorrectly rejects some
    // supported mice, including the Model D V1 (258A:0033).
    const collections = device.collections || [];

    // Some Chromium/macOS HID descriptors do not expose the vendor usage page
    // consistently through the WebHID collection tree. Use the VID as the
    // initial compatibility gate, as the Model D V1 is known to use this
    // protocol, and inspect all exposed collections for the long report.
    // If 0x06 is not advertised, MouseFlash's protocol defaults to 0x04.
    const hasLongConfig = collections.some(collection =>
      (collection.featureReports || []).some(report => report.reportId === REPORT_CONFIG_LONG)
    );
    return { reportId: hasLongConfig ? REPORT_CONFIG_LONG : REPORT_CONFIG };
  }

  function assertReady(device) {
    if (!device || !device.opened) {
      throw new Error("Connect this HID interface in Devices before using lighting controls.");
    }
    const transport = findTransport(device);
    if (!transport) {
      throw new Error("No supported SinoWealth vendor feature-report collection was found.");
    }
    return transport;
  }

  function normalize(view, reportId) {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    let body;
    if (bytes[0] === reportId && bytes[1] === CMD_GET_CONFIG) {
      body = new Uint8Array(bytes);
    } else if (bytes[0] === CMD_GET_CONFIG) {
      body = new Uint8Array(bytes.length + 1);
      body[0] = reportId;
      body.set(bytes, 1);
    } else {
      throw new Error("The mouse returned an unexpected configuration report. Reconnect it and try again.");
    }

    let configSize = CONFIG_SIZE_DEFAULT;
    if (body.length >= CONFIG_SIZE_MIN && body.length <= CONFIG_SIZE_MAX) {
      configSize = body.length;
    }
    const raw = new Uint8Array(REPORT_SIZE);
    raw.set(body.subarray(0, Math.min(body.length, REPORT_SIZE)));
    return { raw, configSize, reportId };
  }

  function readColor(buf, offset, order) {
    const a = buf[offset], b = buf[offset + 1], c = buf[offset + 2];
    const g = order === "rbg" ? c : b;
    const blue = order === "rbg" ? b : c;
    return "#" + [a, g, blue].map(n => n.toString(16).padStart(2, "0")).join("");
  }

  function writeColor(buf, offset, value, order) {
    const match = /^#?([0-9a-f]{6})$/i.exec(String(value).trim());
    if (!match) throw new TypeError("Choose a valid six-digit hexadecimal colour.");
    const n = parseInt(match[1], 16);
    const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    buf[offset] = r;
    buf[offset + 1] = order === "rbg" ? b : g;
    buf[offset + 2] = order === "rbg" ? g : b;
  }

  function decode(rawReport, options = {}) {
    const order = options.ledOrder || "rbg";
    const raw = rawReport.raw;
    const effect = raw[C.effect] <= 10 ? raw[C.effect] : 0;
    const params = {};
    for (const [id, spec] of Object.entries(EFFECT_BYTES)) {
      const mode = raw[spec.mode];
      const setting = { speed: mode & 0x0f, brightness: (mode >> 4) & 0x0f };
      if (spec.dir !== undefined) setting.direction = raw[spec.dir];
      if (spec.colors !== undefined) {
        setting.colors = [];
        for (let i = 0; i < spec.count; i++) {
          setting.colors.push(readColor(raw, spec.colors + i * 3, order));
        }
      }
      if (spec.countAt !== undefined) setting.colorCount = raw[spec.countAt];
      params[id] = setting;
    }
    return {
      effect,
      effectName: EFFECTS[effect].name,
      params,
      raw: new Uint8Array(raw),
      configSize: rawReport.configSize,
      reportId: rawReport.reportId,
      ledOrder: order
    };
  }

  function encode(current, changes = {}) {
    if (!current || !(current.raw instanceof Uint8Array)) {
      throw new TypeError("Read the current lighting configuration before applying changes.");
    }
    const effect = Number(changes.effect ?? current.effect);
    if (!Number.isInteger(effect) || effect < 0 || effect > 10) {
      throw new RangeError("Select a valid lighting effect.");
    }
    const raw = new Uint8Array(current.raw);
    raw[C.command] = CMD_GET_CONFIG;
    raw[C.writeLen] = (current.configSize - 8) & 255;
    raw[C.effect] = effect;

    const spec = EFFECT_BYTES[effect];
    if (!spec) return raw;
    const setting = changes.settings || current.params[effect] || {};

    if (spec.mode !== undefined) {
      const old = raw[spec.mode];
      const params = EFFECTS[effect].params;
      const speed = params.includes("speed") ? (setting.speed || 1) : (old & 0x0f);
      const brightness = params.includes("brightness") ? (setting.brightness || 1) : ((old >> 4) & 0x0f);
      if (params.includes("speed") && (!Number.isInteger(speed) || speed < 1 || speed > 3)) {
        throw new RangeError("Speed must be between 1 and 3.");
      }
      if (params.includes("brightness") && (!Number.isInteger(brightness) || brightness < 1 || brightness > 4)) {
        throw new RangeError("Brightness must be between 1 and 4.");
      }
      raw[spec.mode] = ((brightness & 0x0f) << 4) | (speed & 0x0f);
    }
    if (spec.dir !== undefined && setting.direction !== undefined) {
      if (!Number.isInteger(setting.direction) || setting.direction < 0 || setting.direction > 255) {
        throw new RangeError("Direction must be a valid byte value.");
      }
      raw[spec.dir] = setting.direction;
    }
    if (spec.countAt !== undefined && setting.colorCount !== undefined) {
      const count = Number(setting.colorCount || 1);
      if (!Number.isInteger(count) || count < 1 || count > spec.count) {
        throw new RangeError("Breathing colour count must be between 1 and 7.");
      }
      raw[spec.countAt] = count;
    }
    if (spec.colors !== undefined && Array.isArray(setting.colors)) {
      for (let i = 0; i < Math.min(spec.count, setting.colors.length); i++) {
        writeColor(raw, spec.colors + i * 3, setting.colors[i], current.ledOrder || "rbg");
      }
    }
    return raw;
  }

  async function read(device, options = {}) {
    const transport = assertReady(device);
    await device.sendFeatureReport(REPORT_CMD, new Uint8Array([CMD_GET_CONFIG, 0, 0, 0, 0]));
    await wait(SETTLE_MS);
    const view = await device.receiveFeatureReport(transport.reportId);
    return decode(normalize(view, transport.reportId), options);
  }

  async function write(device, current, changes = {}) {
    const transport = assertReady(device);
    if (current.reportId !== transport.reportId) {
      throw new Error("The saved configuration belongs to a different HID report interface.");
    }
    const output = encode(current, changes);
    try {
      // WebHID expects the report ID as the first argument and the report
      // payload (without its ID byte) as the second argument. This matches
      // MouseFlash's write transport.
      await device.sendFeatureReport(transport.reportId, output.subarray(1));
    } catch (error) {
      const name = error && error.name ? error.name : "HIDError";
      const message = error && error.message ? error.message : String(error);
      throw new Error("HID feature report 0x" + transport.reportId.toString(16).padStart(2, "0") +
        " write failed (" + name + "): " + message);
    }
    await wait(SETTLE_MS);
    return true;
  }

  window.CoreHID = window.CoreHID || {};
  window.CoreHID.Lighting = Object.freeze({
    effects: EFFECTS,
    isSupported: device => Boolean(findTransport(device)),
    read,
    write,
    decode,
    encode
  });
})();