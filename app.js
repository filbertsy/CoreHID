(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const pages = ["overview", "devices", "lighting"];
  let hidManager;
  let devices = [];
  let toastTimer;
  let lightingConfig = null;
  let lightingDevice = null;
  let lightingBusy = false;
  const FORGOTTEN_KEY = "corehid:forgotten-devices";

  function forgottenDevices() {
    try { return new Set(JSON.parse(localStorage.getItem(FORGOTTEN_KEY) || "[]")); }
    catch (_) { return new Set(); }
  }

  function rememberForgotten(key) {
    const forgotten = forgottenDevices();
    forgotten.add(key);
    localStorage.setItem(FORGOTTEN_KEY, JSON.stringify([...forgotten]));
  }

  function allowDeviceAgain(key) {
    const forgotten = forgottenDevices();
    forgotten.delete(key);
    localStorage.setItem(FORGOTTEN_KEY, JSON.stringify([...forgotten]));
  }

  function notify(message) {
    const toast = $("#toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 3000);
  }

  function navigate(page) {
    if (!pages.includes(page)) return;
    $$(".page").forEach(el => el.classList.toggle("active-page", el.id === "page-" + page));
    $$(".nav-item[data-page]").forEach(el => el.classList.toggle("active", el.dataset.page === page));
    $("#breadcrumb-current").textContent = page[0].toUpperCase() + page.slice(1);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function hex(value) {
    return "0x" + Number(value).toString(16).toUpperCase().padStart(4, "0");
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[character]));
  }

  // WebHID does not expose a universal physical-device ID. This groups
  // interfaces sharing the same reported identity; serial number helps
  // distinguish identical units when the device provides one.
  function identityKey(device) {
    return [
      device.vendorId,
      device.productId,
      device.productName || "",
      device.serialNumber || ""
    ].join("|");
  }

  function groupedDevices() {
    const groups = new Map();
    for (const entry of devices) {
      const key = identityKey(entry.device);
      if (!groups.has(key)) groups.set(key, { key, device: entry.device, entries: [] });
      groups.get(key).entries.push(entry);
    }
    return [...groups.values()];
  }

  function renderDevices() {
    const groups = groupedDevices();
    const connectedGroups = groups.filter(group => group.entries.some(entry => entry.state === "connected"));
    const usbPresentGroups = groups.filter(group => group.entries.some(entry => entry.usbConnected));
    const connectedInterfaces = devices.filter(entry => entry.state === "connected").length;

    $("#device-count").textContent = groups.length;
    $("#devices-total").textContent = groups.length;
    $("#stat-saved").textContent = groups.length;
    $("#stat-connected").textContent = connectedInterfaces;
    $("#connection-dot").classList.toggle("connected", connectedGroups.length > 0);
    $("#connection-label").textContent = connectedGroups.length
      ? connectedGroups.length + " device" + (connectedGroups.length === 1 ? "" : "s") + " connected"
      : groups.length ? "Devices saved" : "No device connected";
    $("#connection-subtitle").textContent = connectedGroups.length
      ? connectedInterfaces + " HID interface" + (connectedInterfaces === 1 ? "" : "s") + " open."
      : groups.length ? "Saved devices are ready to connect." : "Add a device to save its browser permission.";

    const list = $("#device-list");
    if (!groups.length) {
      list.innerHTML = '<div class="empty-state"><div class="empty-graphic"><span>⌁</span><i></i></div><h3>No saved devices</h3><p>Press Add device and select your mouse in the browser permission window. It will be saved here without opening the connection.</p><button class="primary-button" id="add-empty">＋ Add a device</button></div>';
      $("#add-empty").addEventListener("click", addDevice);
      return;
    }

    const usbConnectedGroups = usbPresentGroups;
    const usbBanner = usbConnectedGroups.length
      ? '<div class="usb-connected-banner"><span class="usb-connected-indicator"></span><div><strong>USB Connected!</strong><small>' +
        escapeHtml(usbConnectedGroups.map(group => group.device.productName || ("HID device " + hex(group.device.vendorId) + ":" + hex(group.device.productId))).join(" · ")) +
        '</small></div></div>'
      : '<div class="usb-missing-banner"><span class="usb-missing-indicator"></span><div><strong>No USB device detected</strong><small>The saved device is not currently detected by the browser. Plug it in, then refresh the list.</small></div></div>';

    list.innerHTML = usbBanner + groups.map((group, index) => {
      const entries = group.entries;
      const active = entries.filter(entry => entry.state === "connected").length;
      const errors = entries.filter(entry => entry.error);
      const state = active === entries.length ? "Connected"
        : active > 0 ? "Partially connected"
        : errors.length ? "Connection error"
        : "Saved · not connected";
      const first = group.device;
      const reports = entries.map((entry, interfaceIndex) => {
        const collections = (entry.device.collections || []).map((collection, collectionIndex) => {
          const reportLines = []
            .concat((collection.inputReports || []).map(report => "Input report " + report.reportId + " · " + report.items.length + " item(s)"))
            .concat((collection.outputReports || []).map(report => "Output report " + report.reportId + " · " + report.items.length + " item(s)"))
            .concat((collection.featureReports || []).map(report => "Feature report " + report.reportId + " · " + report.items.length + " item(s)"));
          return "Collection " + collectionIndex + " · usage page " + hex(collection.usagePage || 0) +
            " · usage " + hex(collection.usage || 0) + "\n" +
            (reportLines.length ? reportLines.join("\n") : "No report descriptors exposed");
        }).join("\n\n");
        return "Interface " + (interfaceIndex + 1) + " — " + (entry.state === "connected" ? "connected" : "saved") +
          "\n" + (collections || "No collections exposed.") +
          (entry.error ? "\nError: " + entry.error : "");
      }).join("\n\n--------------------\n\n");

      const action = active
        ? '<button class="outline-button" data-disconnect="' + index + '">Disconnect</button>'
        : '<button class="primary-button" data-connect="' + index + '">Connect</button>';
      return '<article class="device-card">' +
        '<div class="device-card-head"><div class="device-symbol">⌁</div><div>' +
        '<div class="device-name">' + escapeHtml(first.productName || ("HID device " + hex(first.vendorId) + ":" + hex(first.productId))) + '</div>' +
        '<div class="device-sub">' + state + ' · ' + entries.length + ' HID interface' + (entries.length === 1 ? "" : "s") + '</div>' +
        '</div><div class="device-actions">' + action +
        '<button class="outline-button" data-forget="' + index + '">Forget</button></div></div>' +
        (errors.length ? '<div class="small-note" role="status">' + escapeHtml(errors.map(entry => entry.error).join(" · ")) + '</div>' : '') +
        '<div class="device-details">' +
        '<div class="detail-cell"><span>VENDOR ID</span><b>' + hex(first.vendorId) + '</b></div>' +
        '<div class="detail-cell"><span>PRODUCT ID</span><b>' + hex(first.productId) + '</b></div>' +
        '<div class="detail-cell"><span>HID INTERFACES</span><b>' + entries.length + '</b></div>' +
        '<div class="detail-cell"><span>SERIAL NUMBER</span><b>' + escapeHtml(first.serialNumber || "Not provided") + '</b></div>' +
        '</div><details class="collection-list" id="reports-' + index + '"><summary>Inspect HID interfaces and reports</summary><pre>' +
        escapeHtml(reports) + '</pre></details></article>';
    }).join("");

    $$("[data-connect]").forEach(button => button.addEventListener("click", async () => {
      const group = groupedDevices()[Number(button.dataset.connect)];
      if (!group) return;
      button.disabled = true;
      const result = await Promise.all(group.entries.map(entry => hidManager.connect(entry.device)));
      devices = hidManager.snapshot();
      renderDevices();
      renderLighting();
      const opened = result.filter(entry => entry.state === "connected").length;
      notify(opened + " of " + result.length + " HID interface(s) connected.");
    }));

    $$("[data-disconnect]").forEach(button => button.addEventListener("click", async () => {
      const group = groupedDevices()[Number(button.dataset.disconnect)];
      if (!group) return;
      await Promise.all(group.entries.map(entry => hidManager.disconnect(entry.device)));
      devices = hidManager.snapshot();
      renderDevices();
      renderLighting();
      notify("Device disconnected. Its browser permission is still saved.");
    }));

    $$("[data-forget]").forEach(button => button.addEventListener("click", async () => {
      const group = groupedDevices()[Number(button.dataset.forget)];
      if (!group) return;
      rememberForgotten(group.key);
      await Promise.all(group.entries.map(entry => hidManager.forget(entry.device)));
      devices = hidManager.snapshot();
      renderDevices();
      notify("Device removed from CoreHID. Browser permission may still be managed in site settings.");
    }));
  }

  async function addDevice() {
    if (!hidManager.supported) {
      notify("WebHID requires HTTPS and a supported Chromium-based browser.");
      return;
    }
    try {
      const selected = await hidManager.requestDevices();
      selected.forEach(entry => allowDeviceAgain(identityKey(entry.device)));
      devices = hidManager.snapshot();
      renderDevices();
      renderLighting();
      const count = groupedDevices().length;
      notify(selected.length ? "Permission saved. " + count + " device card(s) available — press Connect when ready." : "No device selected.");
    } catch (error) {
      if (error && error.name === "NotFoundError") notify("No device selected.");
      else notify("Could not add device: " + (error && error.message ? error.message : "unknown error"));
    }
  }

  async function refreshDevices() {
    if (!hidManager.supported) {
      notify("WebHID is unavailable. Use HTTPS in a supported Chromium browser.");
      return;
    }
    await hidManager.restore();
    const forgotten = forgottenDevices();
    for (const entry of hidManager.snapshot()) {
      if (forgotten.has(identityKey(entry.device))) await hidManager.forget(entry.device);
    }
    devices = hidManager.snapshot();
    renderDevices();
    renderLighting();
    notify(devices.length ? "Saved device permissions refreshed." : "No previously approved devices found.");
  }


  function supportedLightingEntries() {
    // Show compatible devices even when their HID interface is not open yet.
    // The Lighting page can then offer an explicit Connect action instead of
    // incorrectly reporting that no compatible mouse exists.
    return devices.filter(entry =>
      window.CoreHID.Lighting.isSupported(entry.device)
    );
  }

  function lightingSelectHtml(entries) {
    return entries.map((entry, index) =>
      '<option value="' + index + '">' +
      escapeHtml(entry.device.productName || ("HID " + hex(entry.device.vendorId) + ":" + hex(entry.device.productId))) +
      ' · ' + hex(entry.device.vendorId) + ":" + hex(entry.device.productId) + '</option>'
    ).join("");
  }

  function renderLighting() {
    const root = $("#lighting-workspace");
    if (!root) return;
    const entries = supportedLightingEntries();
    if (!entries.length) {
      lightingDevice = null;
      lightingConfig = null;
      root.innerHTML = '<div class="lighting-empty"><div class="empty-graphic"><span>✧</span></div><h3>No supported mouse permission found</h3><p>Add the Model D in Devices first. CoreHID currently checks Glorious-compatible vendor IDs 258A and 3794.</p><button class="primary-button" data-lighting-goto-devices>Open Devices</button></div>';
      const go = root.querySelector("[data-lighting-goto-devices]");
      if (go) go.addEventListener("click", () => navigate("devices"));
      return;
    }

    if (!lightingDevice || !entries.some(entry => entry.device === lightingDevice)) {
      lightingDevice = entries[0].device;
      lightingConfig = null;
    }

    const selectedIndex = entries.findIndex(entry => entry.device === lightingDevice);
    const currentEffect = lightingConfig ? lightingConfig.effect : 0;
    const effectOptions = window.CoreHID.Lighting.effects.map(effect =>
      '<option value="' + effect.id + '"' + (effect.id === currentEffect ? " selected" : "") + '>' + effect.name + '</option>'
    ).join("");

    let controls = '<div class="lighting-read-state">' +
      (lightingConfig ? '<span class="status-pill good">Configuration loaded</span><span class="mono">Report 0x' + lightingConfig.reportId.toString(16).padStart(2, "0") + ' · ' + lightingConfig.configSize + ' bytes</span>' :
      '<span class="status-pill">Read the mouse configuration to begin</span>') + '</div>';

    if (lightingConfig) {
      const effect = window.CoreHID.Lighting.effects[currentEffect];
      const setting = lightingConfig.params[currentEffect] || {};
      const fields = [];
      if (effect.params.includes("speed")) {
        fields.push('<label class="lighting-field"><span>Speed <b id="lighting-speed-value">' + (setting.speed || 1) + '</b></span><input id="lighting-speed" type="range" min="1" max="3" step="1" value="' + (setting.speed || 1) + '"><small>1 · Slow &nbsp; 2 · Medium &nbsp; 3 · Fast</small></label>');
      }
      if (effect.params.includes("brightness")) {
        fields.push('<label class="lighting-field"><span>Brightness <b id="lighting-brightness-value">' + (setting.brightness || 1) + '</b></span><input id="lighting-brightness" type="range" min="1" max="4" step="1" value="' + (setting.brightness || 1) + '"><small>1 · Low to 4 · High</small></label>');
      }
      if (effect.params.includes("direction")) {
        fields.push('<label class="lighting-field"><span>Direction</span><select id="lighting-direction"><option value="0"' + (setting.direction === 0 ? " selected" : "") + '>Forward</option><option value="1"' + (setting.direction === 1 ? " selected" : "") + '>Reverse</option></select></label>');
      }
      if (effect.params.includes("colorCount")) {
        fields.push('<label class="lighting-field"><span>Colour count <b id="lighting-count-value">' + (setting.colorCount || 1) + '</b></span><input id="lighting-count" type="range" min="1" max="7" step="1" value="' + (setting.colorCount || 1) + '"><small>Number of colours used by Breathing</small></label>');
      }
      if (effect.params.includes("colors")) {
        const count = effect.colors;
        const activeCount = currentEffect === 3 ? Math.max(1, Math.min(7, setting.colorCount || 1)) : count;
        const colorInputs = Array.from({length: count}, (_, i) =>
          '<label class="color-field"><span>Colour ' + (i + 1) + '</span><input type="color" data-lighting-color="' + i + '" value="' + (setting.colors[i] || "#ffffff") + '"' + (i >= activeCount ? ' disabled' : '') + '></label>'
        ).join("");
        fields.push('<div class="lighting-colors"><div class="lighting-field-heading">LED colours</div><div class="color-grid">' + colorInputs + '</div></div>');
      }
      controls += '<div class="lighting-controls">' + fields.join("") + '</div>';
    }

    const selectedEntry = entries[selectedIndex];
    const selectedIsOpen = Boolean(selectedEntry && selectedEntry.device.opened);
    root.innerHTML = '<div class="lighting-device-row"><label>Compatible device<select id="lighting-device">' + lightingSelectHtml(entries) + '</select></label>' +
      (selectedIsOpen
        ? '<span class="status-pill good">HID interface open</span>'
        : '<button class="primary-button" id="lighting-connect" ' + (lightingBusy ? "disabled" : "") + '>Connect device</button>') +
      '<button class="outline-button" id="lighting-read" ' + (!selectedIsOpen || lightingBusy ? "disabled" : "") + '>↻ Read settings</button></div>' +
      '<div class="lighting-editor"><div class="lighting-editor-head"><div><div class="eyebrow">ONBOARD LIGHTING</div><h2>Lighting effects</h2><p>Read the current profile, adjust its lighting fields, then apply.</p></div><span class="protocol-tag">SinoWealth / HID</span></div>' +
      (lightingConfig ? '<label class="lighting-effect-label">Lighting effect<select id="lighting-effect">' + effectOptions + '</select></label>' : '') +
      controls +
      '<div class="lighting-actions"><span id="lighting-status" role="status">Changes are not sent until Apply.</span><button class="primary-button" id="lighting-apply" ' + (!lightingConfig || lightingBusy ? "disabled" : "") + '>Apply lighting</button></div></div>' +
      '<div class="lighting-footnote">CoreHID preserves unrecognized configuration bytes. Lighting protocol support is limited to devices matching the exposed SinoWealth vendor reports; model compatibility still depends on firmware.</div>';

    const deviceSelect = $("#lighting-device", root);
    deviceSelect.value = String(Math.max(0, selectedIndex));
    deviceSelect.addEventListener("change", () => {
      const next = entries[Number(deviceSelect.value)];
      lightingDevice = next ? next.device : null;
      lightingConfig = null;
      renderLighting();
    });

    const connectButton = $("#lighting-connect", root);
    if (connectButton) connectButton.addEventListener("click", async () => {
      if (!lightingDevice || lightingBusy) return;
      lightingBusy = true;
      renderLighting();
      try {
        const entry = devices.find(item => item.device === lightingDevice);
        if (!entry) throw new Error("The selected HID interface is no longer available.");
        await hidManager.connect(lightingDevice);
        devices = hidManager.snapshot();
        const updated = devices.find(item => item.device === lightingDevice);
        if (!updated || updated.state !== "connected") {
          throw new Error(updated && updated.error ? updated.error : "The browser did not open this HID interface.");
        }
        notify("HID interface connected. You can now read lighting settings.");
      } catch (error) {
        notify("Connection failed: " + (error.message || "unknown error"));
      } finally {
        lightingBusy = false;
        renderDevices();
        renderLighting();
      }
    });

    const readButton = $("#lighting-read", root);
    readButton.addEventListener("click", readLightingConfig);

    const effectSelect = $("#lighting-effect", root);
    if (effectSelect) effectSelect.addEventListener("change", () => {
      const next = Number(effectSelect.value);
      lightingConfig.effect = next;
      lightingConfig.effectName = window.CoreHID.Lighting.effects[next].name;
      renderLighting();
    });

    const speed = $("#lighting-speed", root);
    if (speed) speed.addEventListener("input", () => {
      $("#lighting-speed-value", root).textContent = speed.value;
      lightingConfig.params[lightingConfig.effect].speed = Number(speed.value);
    });
    const brightness = $("#lighting-brightness", root);
    if (brightness) brightness.addEventListener("input", () => {
      $("#lighting-brightness-value", root).textContent = brightness.value;
      lightingConfig.params[lightingConfig.effect].brightness = Number(brightness.value);
    });
    const direction = $("#lighting-direction", root);
    if (direction) direction.addEventListener("change", () => {
      lightingConfig.params[lightingConfig.effect].direction = Number(direction.value);
    });
    const count = $("#lighting-count", root);
    if (count) count.addEventListener("input", () => {
      $("#lighting-count-value", root).textContent = count.value;
      lightingConfig.params[lightingConfig.effect].colorCount = Number(count.value);
      root.querySelectorAll("[data-lighting-color]").forEach(input => {
        input.disabled = Number(input.dataset.lightingColor) >= Number(count.value);
      });
    });
    root.querySelectorAll("[data-lighting-color]").forEach(input => input.addEventListener("input", () => {
      lightingConfig.params[lightingConfig.effect].colors[Number(input.dataset.lightingColor)] = input.value;
    }));

    const applyButton = $("#lighting-apply", root);
    if (applyButton) applyButton.addEventListener("click", applyLightingConfig);
  }

  async function readLightingConfig() {
    if (!lightingDevice || lightingBusy) return;
    lightingBusy = true;
    renderLighting();
    try {
      lightingConfig = await window.CoreHID.Lighting.read(lightingDevice);
      notify("Lighting configuration read from the mouse.");
    } catch (error) {
      notify("Lighting read failed: " + (error.message || "unknown error"));
    } finally {
      lightingBusy = false;
      renderLighting();
    }
  }

  async function applyLightingConfig() {
    if (!lightingDevice || !lightingConfig || lightingBusy) return;
    lightingBusy = true;
    renderLighting();
    try {
      const effect = lightingConfig.effect;
      const settings = {...(lightingConfig.params[effect] || {})};
      settings.colors = settings.colors ? [...settings.colors] : undefined;
      await window.CoreHID.Lighting.write(lightingDevice, lightingConfig, { effect, settings });
      try {
        lightingConfig = await window.CoreHID.Lighting.read(lightingDevice);
        notify("Lighting settings written and verified by reading them back.");
      } catch (verifyError) {
        notify("Write command sent, but verification read failed: " +
          (verifyError && verifyError.name ? verifyError.name + ": " : "") +
          (verifyError.message || "unknown read error"));
      }
    } catch (error) {
      notify("Lighting write failed: " +
        (error && error.name ? error.name + ": " : "") +
        (error.message || "unknown HID error"));
    } finally {
      lightingBusy = false;
      renderLighting();
    }
  }

  function init() {
    hidManager = new window.CoreHID.HIDManager();
    devices = hidManager.snapshot();

    hidManager.addEventListener("change", () => {
      devices = hidManager.snapshot();
      renderDevices();
      renderLighting();
    });
    hidManager.addEventListener("inputreport", () => {
      // Deliberately do not redraw the entire device list for every mouse movement.
    });
    hidManager.addEventListener("devicedisconnect", () => notify("A saved HID device was physically disconnected."));

    document.querySelectorAll(".nav-item[data-page]").forEach(button => button.addEventListener("click", () => { navigate(button.dataset.page); if (button.dataset.page === "lighting") renderLighting(); }));
    document.querySelectorAll("[data-goto]").forEach(button => button.addEventListener("click", () => { navigate(button.dataset.goto); if (button.dataset.goto === "lighting") renderLighting(); }));
    $("#connect-main").addEventListener("click", addDevice);
    $("#add-device").addEventListener("click", addDevice);
    $("#refresh-devices").addEventListener("click", refreshDevices);

    const available = hidManager.supported;
    $("#stat-support").textContent = available ? "Ready" : "No";
    $("#support-detail").textContent = available ? "WebHID available in this browser" : "Use HTTPS in a supported Chromium browser";

    renderDevices();
    renderLighting();
    if (available) {
      hidManager.restore().then(async () => {
        const forgotten = forgottenDevices();
        for (const entry of hidManager.snapshot()) {
          if (forgotten.has(identityKey(entry.device))) await hidManager.forget(entry.device);
        }
        devices = hidManager.snapshot();
        renderDevices();
        renderLighting();
      }).catch(() => { renderDevices(); renderLighting(); });
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();