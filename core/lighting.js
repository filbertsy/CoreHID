(() => {
  "use strict";

  // CoreHID's first lighting transport adapter.
  // Protocol reference: MouseFlash SinoWealth protocol (vendor usage page 0xFF00).
  // This adapter is deliberately limited to devices exposing the expected
  // SinoWealth/Glorious vendor collection and feature-report layout.

  const VENDOR_IDS = new Set([0x258a, 0x3794]);
  const VENDOR_USAGE_PAGE = 0xff00;
  const REPORT_COMMAND = 0x05;
  const REPORT_CONFIG = 0x04;
  const REPORT_CONFIG_LONG = 0x06;
  const COMMAND_GET_CONFIG = 0x11;
  const CONFIG_MIN = 123;
  const CONFIG_MAX = 167;
  const CONFIG_DEFAULT = 131;
  const REPORT_SIZE = 520;
  const SETTLE_MS = 20;

  const EFFECTS = [
    { id: 0, name: "Off", colors: 0 },
    { id: 1, name: "Glorious", colors: 0 },
    { id: 2, name: "Solid", colors: 1 },
    { id: 3, name: "Breathing", colors: 7 },
    { id: 4, name: "Tail", colors: 0 },
    { id: 5, name: "Seamless Breathing", colors: 0 },
    { id: 6, name: "Constant RGB", colors: 6 },
    { id: 7, name: "Rave", colors: 2 },
    { id: 8, name: "Random", colors: 0 },
    { id: 9, name: "Wave", colors: 0 },
    { id: 10, name: "Single Breathing", colors: 1 }
  ];

  const SPECS = {
    1: { mode: 54, direction: 55 },
    2: { mode: 56, colors: 57, count: 1 },
    3: { mode: 60, colorCount: 61, colors: 62, count: 7 },
    4: { mode: 83 },
    5: { mode: 84 },
    6: { mode: 85, colors: 86, count: 6 },
    7: { mode: 116, colors: 117, count: 2 },
    8: { mode: 123 },
    9: { mode: 124 },
    10: { mode: 125, colors: 126, count: 1 }
  };

  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

  function hasFeature(collection, reportId) {
    return (collection.featureReports || []).some(report => report.reportId === reportId);
  }

  function findTransport(device) {
    if (!device || !VENDOR_IDS.has(device.vendorId)) return null;
    const collection = (device.collections || []).find(item =>
      item.usagePage === VENDOR_USAGE_PAGE &&
      hasFeature(item, REPORT_COMMAND) &&
      (hasFeature(item, REPORT_CONFIG) || hasFeature(item, REPORT_CONFIG_LONG))
    );
    if (!collection) return null;
    return {
      collection,
      reportId: hasFeature(collection, REPORT_CONFIG_LONG)
        ? REPORT_CONFIG_LONG
        : REPORT_CONFIG
    };
  }

  function assertOpen(device) {
    if (!device || !device.opened) {
      throw new Error("Connect the HID device in CoreHID before using lighting controls.");
    }
  }

  function normalizeReport(view, reportId) {
    const bytes = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    let normalized;
    if (bytes[0] === reportId && bytes[1] === COMMAND_GET_CONFIG) {
      normalized = new Uint8Array(bytes);
    } else if (bytes[0] === COMMAND_GET_CONFIG) {
      normalized = new Uint8Array(bytes.length + 1);
      normalized[0] = reportId;
      normalized.set(bytes, 1);
    } else {
      throw new Error("The device returned an unexpected configuration report.");
    }

    const actualLength = normalized.length;
    if (actualLength < CONFIG_MIN) {
      throw new Error("The configuration report is shorter than the supported SinoWealth layout.");
    }
    const configSize = actualLength <= CONFIG_MAX ? actualLength : CONFIG_DEFAULT;
    const raw = new Uint8Array(REPORT_SIZE);
    raw.set(normalized.subarray(0, Math.min(normalized.length, REPORT_SIZE)));
    return { raw, configSize, reportId };
  }

  function readColor(raw, offset, order) {
    const r = raw[offset], second = raw[offset + 1], third = raw[offset + 2];
    const g = order === "rbg" ? third : second;
    const b = order === "rbg" ? second : third;
    return "#" + [r, g, b].map(value => value.toString(16).padStart(2, "0")).join("");
  }

  function writeColor(raw, offset, value, order) {
    if (typeof value !== "string" || !/^#?[0-9a-f]{6}$/i.test(value)) {
      throw new TypeError("Colours must be six-digit hexadecimal values.");
    }
    const hex = value.replace("#", "");
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    raw[offset] = r;
    raw[offset + 1] = order === "rbg" ? b : g;
    raw[offset + 2] = order === "rbg" ? g : b;
  }

  function decodeLighting(report, options = {}) {
    const order = options.ledOrder || "rbg";
    const raw = report.raw;
    const effectId = raw[53] <= 10 ? raw[53] : 0;
    const params = {};

    for (const [idText, spec] of Object.entries(SPECS)) {
      const id = Number(idText);
      const mode = raw[spec.mode];
      const setting = {
        speed: mode & 0x0f,
        brightness: (mode >> 4) & 0x0f
      };
      if (spec.direction !== undefined) setting.direction = raw[spec.direction];
      if (spec.colors !== undefined) {
        setting.colors = [];
        for (let i = 0; i < spec.count; i++) {
          setting.colors.push(readColor(raw, spec.colors + i * 3, order));
        }
      }
      if (spec.colorCount !== undefined) setting.colorCount = raw[spec.colorCount];
      params[id] = setting;
    }

    return {
      effect: effectId,
      effectName: EFFECTS[effectId].name,
      params,
      configSize: report.configSize,
      ledOrder: order,
      raw: new Uint8Array(raw),
      reportId: report.reportId
    };
  }

  function encodeLighting(current, changes = {}) {
    if (!current || !(current.raw instanceof Uint8Array)) {
      throw new TypeError("A lighting configuration returned by read() is required.");
    }
    const effect = Number(changes.effect ?? current.effect);
    if (!Number.isInteger(effect) || effect < 0 || effect > 10) {
      throw new RangeError("Unknown lighting effect.");
    }

    const raw = new Uint8Array(current.raw);
    const order = current.ledOrder || "rbg";
    raw[1] = COMMAND_GET_CONFIG;
    raw[3] = (current.configSize - 8) & 0xff;
    raw[53] = effect;

    // Only fields belonging to the selected lighting effect are changed.
    // DPI, sensor, polling, unknown bytes and all other effects stay untouched.
    const spec = SPECS[effect];
    if (!spec) return raw;

    const setting = changes.settings || current.params[effect] || {};
    if (spec.mode !== undefined) {
      const speed = setting.speed ?? (raw[spec.mode] & 0x0f);
      const brightness = setting.brightness ?? ((raw[spec.mode] >> 4) & 0x0f);
      if (!Number.isInteger(speed) || speed < 0 || speed > 15) {
        throw new RangeError("Lighting speed must be between 0 and 15.");
      }
      if (!Number.isInteger(brightness) || brightness < 0 || brightness > 15) {
        throw new RangeError("Lighting brightness must be between 0 and 15.");
      }
      raw[spec.mode] = (brightness << 4) | speed;
    }
    if (spec.direction !== undefined && setting.direction !== undefined) {
      if (!Number.isInteger(setting.direction) || setting.direction < 0 || setting.direction > 255) {
        throw new RangeError("Lighting direction must be a byte value.");
      }
      raw[spec.direction] = setting.direction;
    }
    if (spec.colorCount !== undefined && setting.colorCount !== undefined) {
      raw[spec.colorCount] = Math.max(1, Math.min(spec.count, Number(setting.colorCount) || 1));
    }
    if (spec.colors !== undefined && Array.isArray(setting.colors)) {
      for (let i = 0; i < Math.min(spec.count, setting.colors.length); i++) {
        writeColor(raw, spec.colors + i * 3, setting.colors[i], order);
      }
    }
    return raw;
  }

  async function read(device, options = {}) {
    assertOpen(device);
    const transport = findTransport(device);
    if (!transport) {
      throw new Error("This device does not expose the supported SinoWealth vendor feature reports (usage page 0xFF00).");
    }

    await device.sendFeatureReport(REPORT_COMMAND, new Uint8Array([
      COMMAND_GET_CONFIG, 0, 0, 0, 0
    ]));
    await wait(SETTLE_MS);
    const view = await device.receiveFeatureReport(transport.reportId);
    const report = normalizeReport(view, transport.reportId);
    return decodeLighting(report, options);
  }

  async function write(device, current, changes = {}) {
    assertOpen(device);
    const transport = findTransport(device);
    if (!transport) {
      throw new Error("This device does not expose the supported SinoWealth vendor feature reports.");
    }
    if (current.reportId !== transport.reportId) {
      throw new Error("The configuration belongs to a different HID report interface.");
    }

    const output = encodeLighting(current, changes);
    // WebHID's sendFeatureReport payload excludes the report-ID byte.
    await device.sendFeatureReport(transport.reportId, output.subarray(1));
    await wait(SETTLE_MS);
    return true;
  }

  window.CoreHID = window.CoreHID || {};
  window.CoreHID.Lighting = Object.freeze({
    effects: EFFECTS,
    isSupported: device => Boolean(findTransport(device)),
    read,
    write,
    decode: decodeLighting,
    encode: encodeLighting
  });
})();