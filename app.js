(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const pages = ["overview", "devices", "lighting", "dpi", "performance", "buttons"];
  let hidManager;
  let devices = [];
  let toastTimer;
  let lightingConfig = null;
  let lightingDevice = null;
  let lightingBusy = false;
  let dpiConfig = null;
  let dpiDevice = null;
  let dpiBusy = false;
  let performanceConfig = null;
  let performanceDevice = null;
  let performanceBusy = false;
  let debounceSelection = "10";
  let buttonDevice = null;
  let buttonState = null;
  let buttonBusy = false;
  let macroDraft = { bank: 0, events: [] };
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
    if (page === "lighting" && !hasConnectedLightingDevice()) page = "overview";
    if (page === "dpi" && !hasConnectedDpiDevice()) page = "overview";
    if (page === "performance" && !hasConnectedPerformanceDevice()) page = "overview";
    if (page === "buttons" && !hasConnectedButtonsDevice()) page = "overview";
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

      const connectionStatus = active === entries.length
        ? '<span class="status-pill good">Auto-connected</span>'
        : active > 0
          ? '<span class="status-pill">Auto-connecting · ' + active + '/' + entries.length + '</span>'
          : '<span class="status-pill">Waiting for device</span>';
      return '<article class="device-card">' +
        '<div class="device-card-head"><div class="device-symbol">⌁</div><div>' +
        '<div class="device-name">' + escapeHtml(first.productName || ("HID device " + hex(first.vendorId) + ":" + hex(first.productId))) + '</div>' +
        '<div class="device-sub">' + state + ' · ' + entries.length + ' HID interface' + (entries.length === 1 ? "" : "s") + '</div>' +
        '</div><div class="device-actions">' + connectionStatus +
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
      renderDpi();
      const count = groupedDevices().length;
      const opened = selected.filter(entry => entry.state === "connected").length;
      notify(selected.length ? "Device permission saved. Auto-connected " + opened + " of " + selected.length + " selected HID interface(s)." : "No device selected.");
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
    await hidManager.autoConnect(hidManager.snapshot());
    const forgotten = forgottenDevices();
    for (const entry of hidManager.snapshot()) {
      if (forgotten.has(identityKey(entry.device))) await hidManager.forget(entry.device);
    }
    devices = hidManager.snapshot();
    renderDevices();
    renderLighting();
    renderDpi();
    notify(devices.length ? "Saved device permissions refreshed." : "No previously approved devices found.");
  }


  function supportedLightingEntries() {
    // Lighting is available only while a compatible physical device is
    // present and its HID interface is open.
    return devices.filter(entry =>
      entry.usbConnected &&
      entry.state === "connected" &&
      entry.device.opened &&
      window.CoreHID.Lighting.isSupported(entry.device)
    );
  }

  function hasConnectedLightingDevice() {
    return supportedLightingEntries().length > 0;
  }

  function hasConnectedDpiDevice() { return supportedLightingEntries().some(entry => window.CoreHID.DPI.isSupported(entry.device)); }

  function hasConnectedPerformanceDevice() { return supportedLightingEntries().some(entry => window.CoreHID.Performance.isSupported(entry.device)); }

  function hasConnectedButtonsDevice() { return supportedLightingEntries().some(entry => window.CoreHID.Buttons.isSupported(entry.device)); }

  function syncLightingNavigation() {
    const available = hasConnectedLightingDevice();
    const navItem = document.querySelector('.nav-item[data-page="lighting"]');
    const lightingPage = $("#page-lighting");
    if (navItem) navItem.style.display = available ? "" : "none";
    const dpiNav = document.querySelector(".nav-item[data-page=dpi]");
    const dpiAvailable = hasConnectedDpiDevice();
    if (dpiNav) dpiNav.style.display = dpiAvailable ? "" : "none";
    const performanceNav = document.querySelector(".nav-item[data-page=performance]");
    const performanceAvailable = hasConnectedPerformanceDevice();
    if (performanceNav) performanceNav.style.display = performanceAvailable ? "" : "none";
    const buttonsNav = document.querySelector(".nav-item[data-page=buttons]");
    const buttonsAvailable = hasConnectedButtonsDevice();
    if (buttonsNav) buttonsNav.style.display = buttonsAvailable ? "" : "none";
    const buttonsPage = $("#page-buttons");
    if (!buttonsAvailable && buttonsPage && buttonsPage.classList.contains("active-page")) navigate("overview");
    const performancePage = $("#page-performance");
    if (!performanceAvailable && performancePage && performancePage.classList.contains("active-page")) navigate("overview");
    const dpiPage = $("#page-dpi");
    if (!dpiAvailable && dpiPage && dpiPage.classList.contains("active-page")) navigate("overview");
    if (!available && lightingPage && lightingPage.classList.contains("active-page")) {
      navigate("overview");
    }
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
    syncLightingNavigation();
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
        ? '<span class="status-pill good">Ready · auto-connected</span>'
        : '<span class="status-pill">Connecting automatically…</span>') +
      '<button class="outline-button" id="lighting-read" ' + (!selectedIsOpen || lightingBusy ? "disabled" : "") + '>↻ Read settings</button></div>' +
      '<div class="lighting-editor"><div class="lighting-editor-head"><div><div class="eyebrow">ONBOARD LIGHTING</div><h2>Lighting effects</h2><p>Read the current profile, adjust its lighting fields, then apply.</p></div><div class="category-header-side"><img class="category-mouse-art" src="IMG_2773.png" alt="CoreHID compatible gaming mouse"><span class="protocol-tag">SinoWealth / HID</span></div></div>' +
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


  function renderDpi() {
    const root = $("#dpi-workspace");
    if (!root) return;
    syncLightingNavigation();
    const entries = supportedLightingEntries().filter(entry => window.CoreHID.DPI.isSupported(entry.device));
    if (!entries.length) { dpiDevice = null; dpiConfig = null; root.innerHTML = ""; return; }
    if (!dpiDevice || !entries.some(entry => entry.device === dpiDevice)) { dpiDevice = entries[0].device; dpiConfig = null; }
    const selectedIndex = entries.findIndex(entry => entry.device === dpiDevice);
    const sensor = dpiConfig ? dpiConfig.sensor : null;
    let stageHtml = "";
    if (dpiConfig) stageHtml = dpiConfig.slots.map((slot,i) =>
      '<div class="dpi-stage"><label class="dpi-stage-toggle"><input type="checkbox" data-dpi-enabled="' + i + '" ' + (slot.enabled ? "checked" : "") + '><span>Stage ' + (i+1) + '</span></label>' +
      '<label>DPI X<input type="number" min="100" max="' + sensor.maxDpi + '" step="100" data-dpi-x="' + i + '" value="' + slot.x + '" ' + (!slot.enabled ? "disabled" : "") + '></label>' +
      '<label class="dpi-y-field">DPI Y<input type="number" min="100" max="' + sensor.maxDpi + '" step="100" data-dpi-y="' + i + '" value="' + slot.y + '" ' + (!slot.enabled || !dpiConfig.xyIndependent ? "disabled" : "") + '></label></div>'
    ).join("");
    root.innerHTML =
      '<div class="lighting-device-row"><label>Compatible device<select id="dpi-device">' + lightingSelectHtml(entries) + '</select></label>' +
      '<span class="status-pill ' + (dpiDevice.opened ? "good" : "") + '">' + (dpiDevice.opened ? "Ready · auto-connected" : "Waiting for connection") + '</span>' +
      '<button class="outline-button" id="dpi-read" ' + (!dpiDevice.opened || dpiBusy ? "disabled" : "") + '>↻ Read settings</button></div>' +
      '<div class="lighting-editor"><div class="lighting-editor-head"><div><div class="eyebrow">SENSOR CONFIGURATION</div><h2>DPI stages</h2><p>Configure the sensitivity stages stored onboard.</p></div><div class="category-header-side"><img class="category-mouse-art" src="IMG_2773.png" alt="CoreHID compatible gaming mouse"><span class="protocol-tag">SinoWealth / HID</span></div></div>' +
      (dpiConfig ? '<div class="dpi-info"><span>Sensor <b>' + escapeHtml(sensor.name) + '</b></span><span>Maximum <b>' + sensor.maxDpi.toLocaleString() + ' DPI</b></span><span>Active stage <b>' + (dpiConfig.activeSlot+1) + '</b></span></div>' +
      '<label class="dpi-independent"><input id="dpi-independent" type="checkbox" ' + (dpiConfig.xyIndependent ? "checked" : "") + '> Separate X and Y sensitivity</label>' +
      '<label class="lighting-effect-label">Active DPI stage<select id="dpi-active">' + dpiConfig.slots.map((s,i) => '<option value="' + i + '" ' + (dpiConfig.activeSlot === i ? "selected" : "") + ' ' + (!s.enabled ? "disabled" : "") + '>Stage ' + (i+1) + ' · ' + s.x.toLocaleString() + ' DPI</option>').join("") + '</select></label>' +
      '<div class="dpi-stage-grid">' + stageHtml + '</div>' :
      '<div class="lighting-read-state"><span class="status-pill">Read the mouse configuration to begin</span></div>') +
      '<div class="lighting-actions"><span id="dpi-status" role="status">Changes are not sent until Apply.</span><button class="primary-button" id="dpi-apply" ' + (!dpiConfig || dpiBusy ? "disabled" : "") + '>Apply DPI settings</button></div></div>' +
      '<div class="lighting-footnote">At least one DPI stage must remain enabled. Sensor range is read from the mouse configuration where supported.</div>';
    const deviceSelect = $("#dpi-device",root);
    deviceSelect.value = String(Math.max(0,selectedIndex));
    deviceSelect.addEventListener("change",()=>{dpiDevice=entries[Number(deviceSelect.value)].device;dpiConfig=null;renderDpi();});
    $("#dpi-read",root).addEventListener("click",readDpiConfig);
    const independent=$("#dpi-independent",root);
    if(independent) independent.addEventListener("change",()=>{dpiConfig.xyIndependent=independent.checked;renderDpi();});
    const active=$("#dpi-active",root);
    if(active) active.addEventListener("change",()=>{dpiConfig.activeSlot=Number(active.value);renderDpi();});
    root.querySelectorAll("[data-dpi-enabled]").forEach(input=>input.addEventListener("change",()=>{
      const slotIndex=Number(input.dataset.dpiEnabled);
      dpiConfig.slots[slotIndex].enabled=input.checked;
      if(!dpiConfig.slots.some(slot=>slot.enabled)){
        dpiConfig.slots[slotIndex].enabled=true;
        input.checked=true;
        notify("At least one DPI stage must remain enabled.");
        return;
      }
      if(!dpiConfig.slots[dpiConfig.activeSlot].enabled) dpiConfig.activeSlot=dpiConfig.slots.findIndex(slot=>slot.enabled);
      renderDpi();
    }));
    root.querySelectorAll("[data-dpi-x]").forEach(input=>input.addEventListener("change",()=>{
      const slot=dpiConfig.slots[Number(input.dataset.dpiX)];slot.x=Number(input.value);if(!dpiConfig.xyIndependent)slot.y=slot.x;
    }));
    root.querySelectorAll("[data-dpi-y]").forEach(input=>input.addEventListener("change",()=>{dpiConfig.slots[Number(input.dataset.dpiY)].y=Number(input.value);}));
    const apply=$("#dpi-apply",root);if(apply)apply.addEventListener("click",applyDpiConfig);
  }

  async function readDpiConfig() {
    if(!dpiDevice||dpiBusy)return;
    dpiBusy=true;renderDpi();
    try { dpiConfig=await window.CoreHID.DPI.read(dpiDevice);notify("DPI configuration read from the mouse."); }
    catch(error) { notify("DPI read failed: "+(error.message||"unknown error")); }
    finally { dpiBusy=false;renderDpi(); }
  }

  async function applyDpiConfig() {
    if(!dpiDevice||!dpiConfig||dpiBusy)return;
    dpiBusy=true;renderDpi();
    try {
      const changes={slots:dpiConfig.slots.map(slot=>({...slot})),activeSlot:dpiConfig.activeSlot,xyIndependent:dpiConfig.xyIndependent};
      await window.CoreHID.DPI.write(dpiDevice,dpiConfig,changes);
      try { dpiConfig=await window.CoreHID.DPI.read(dpiDevice);notify("DPI settings written and verified."); }
      catch(error) { notify("DPI write sent, but verification read failed: "+(error.message||"unknown error")); }
    } catch(error) { notify("DPI write failed: "+(error.message||"unknown error")); }
    finally { dpiBusy=false;renderDpi(); }
  }


  function renderPerformance() {
    const root = $("#performance-workspace");
    if (!root) return;
    syncLightingNavigation();
    const entries = supportedLightingEntries().filter(entry => window.CoreHID.Performance.isSupported(entry.device));
    if (!entries.length) {
      performanceDevice = null; performanceConfig = null;
      root.innerHTML = '<div class="lighting-empty"><h3>No compatible performance device connected</h3><p>Connect a supported SinoWealth mouse to access debounce and lift-off settings.</p></div>';
      return;
    }
    if (!performanceDevice || !entries.some(entry => entry.device === performanceDevice)) {
      performanceDevice = entries[0].device; performanceConfig = null;
    }
    const selected = entries.findIndex(entry => entry.device === performanceDevice);
    const options = entries.map((entry,index)=>'<option value="'+index+'"'+(index===selected?' selected':'')+'>'+escapeHtml(entry.device.productName||"Compatible mouse")+'</option>').join("");
    const lodValue = performanceConfig ? performanceConfig.lod : null;
    const locked = !performanceConfig || performanceConfig.lodLocked;
    root.innerHTML =
      '<div class="lighting-device-row"><label>Compatible device<select id="performance-device">'+options+'</select></label><span class="status-pill good">Ready · auto-connected</span><button class="outline-button" id="performance-read" '+(performanceBusy?'disabled':'')+'>↻ Read settings</button></div>'+
      '<div class="lighting-editor"><div class="lighting-editor-head"><div><div class="eyebrow">SENSOR RESPONSE</div><h2>Performance tuning</h2><p>Adjust click debounce and sensor lift-off behaviour.</p></div><div class="category-header-side"><img class="category-mouse-art" src="IMG_2773.png" alt="CoreHID compatible gaming mouse"><span class="protocol-tag">SinoWealth / HID</span></div></div>'+
      '<div class="performance-grid">'+
      '<section class="performance-card"><div class="eyebrow">CLICK RESPONSE</div><h3>Debounce time</h3><p>Lower values reduce the debounce delay. The device protocol does not expose the current value for reading.</p><label class="performance-control">Requested debounce<select id="performance-debounce">'+[4,6,8,10,12,14,16].map(v=>'<option value="'+v+'"'+(String(v)===debounceSelection?' selected':'')+'>'+v+' ms</option>').join("")+'</select></label><button class="primary-button" id="performance-debounce-apply" '+(performanceBusy?'disabled':'')+'>Apply debounce</button><small class="performance-note">Write-only setting · current value cannot be verified by readback.</small></section>'+
      '<section class="performance-card"><div class="eyebrow">SENSOR HEIGHT</div><h3>Lift-off distance</h3><p>Choose how high the mouse can be lifted before tracking stops.</p><label class="performance-control">Lift-off distance<select id="performance-lod" '+(locked?'disabled':'')+'><option value="1"'+(lodValue===1?' selected':'')+'>Low · 2 mm</option><option value="2"'+(lodValue===2?' selected':'')+'>High · 3 mm</option></select></label><button class="primary-button" id="performance-lod-apply" '+(!performanceConfig||locked||performanceBusy?'disabled':'')+'>Apply lift-off</button><small class="performance-note">'+(performanceConfig?(performanceConfig.lodLocked?'Firmware-managed · separate command not implemented; setting left untouched.':'Read from onboard configuration.'):'Read settings to inspect this option.')+'</small></section></div>'+
      '<div class="lighting-footnote">CoreHID only changes documented settings. Unsupported or firmware-managed values are left untouched.</div></div>';
    $("#performance-device",root).addEventListener("change",e=>{const entry=entries[Number(e.target.value)];performanceDevice=entry?entry.device:null;performanceConfig=null;renderPerformance();});
    $("#performance-read",root).addEventListener("click",readPerformance);
    $("#performance-debounce",root).addEventListener("change",e=>{debounceSelection=e.target.value;});
    $("#performance-debounce-apply",root).addEventListener("click",applyDebounce);
    $("#performance-lod",root).addEventListener("change",e=>{if(performanceConfig)performanceConfig.pendingLod=Number(e.target.value);});
    $("#performance-lod-apply",root).addEventListener("click",applyLiftOff);
  }

  async function readPerformance() {
    if(!performanceDevice||performanceBusy)return;
    performanceBusy=true;renderPerformance();
    try { performanceConfig=await window.CoreHID.Performance.read(performanceDevice); notify("Performance configuration read."); }
    catch(error) { notify("Performance read failed: "+(error.message||"unknown error")); }
    finally { performanceBusy=false;renderPerformance(); }
  }

  async function applyDebounce() {
    if(!performanceDevice||performanceBusy)return;
    performanceBusy=true;renderPerformance();
    try { await window.CoreHID.Performance.setDebounce(performanceDevice,Number(debounceSelection)); notify("Debounce command sent ("+debounceSelection+" ms)."); }
    catch(error) { notify("Debounce write failed: "+(error.message||"unknown error")); }
    finally { performanceBusy=false;renderPerformance(); }
  }

  async function applyLiftOff() {
    if(!performanceDevice||!performanceConfig||performanceConfig.lodLocked||performanceBusy)return;
    const select=$("#performance-lod");
    performanceBusy=true;renderPerformance();
    try {
      await window.CoreHID.Performance.writeLiftOff(performanceDevice,performanceConfig,Number(select?select.value:performanceConfig.pendingLod));
      performanceConfig=await window.CoreHID.Performance.read(performanceDevice);
      notify("Lift-off setting written and verified.");
    } catch(error) { notify("Lift-off write failed: "+(error.message||"unknown error")); }
    finally { performanceBusy=false;renderPerformance(); }
  }


  const BUTTON_LABELS = ["Left Click","Right Click","Middle Click","Back","Forward","DPI"];
  const ACTION_TYPES = [
    ["disabled","Disabled"],["mouse","Mouse button"],["scroll-up","Scroll up"],["scroll-down","Scroll down"],
    ["dpi-cycle","Cycle DPI"],["dpi-up","DPI up"],["dpi-down","DPI down"],["key","Keyboard key"],["macro","Macro"]
  ];
  const MACRO_STORAGE = "corehid:macro-drafts:v1";

  function macroStorageKey(device) {
    return MACRO_STORAGE + ":" + identityKey(device);
  }
  function loadMacroDraft(device, bank) {
    try {
      const all=JSON.parse(localStorage.getItem(macroStorageKey(device))||"{}");
      const saved=all[String(bank)];
      return Array.isArray(saved)?saved:[];
    } catch (_) { return []; }
  }
  function saveMacroDraft(device, bank, events) {
    const key=macroStorageKey(device);let all={};
    try { all=JSON.parse(localStorage.getItem(key)||"{}"); } catch (_) {}
    all[String(bank)]=events;localStorage.setItem(key,JSON.stringify(all));
  }
  function buttonActionType(action) {
    if(!action)return "disabled";
    if(action.type==="mouse")return "mouse";
    if(action.type==="scroll")return action.dir<0?"scroll-down":"scroll-up";
    if(action.type==="dpi")return ["dpi-cycle","dpi-up","dpi-down"][action.mode]||"dpi-cycle";
    if(action.type==="key")return "key";
    if(action.type==="macro")return "macro";
    return "disabled";
  }
  function actionFromButtonRow(row) {
    const type=$("[data-button-action]",row).value;
    const value=$("[data-button-value]",row);
    if(type==="mouse")return {type:"mouse",bits:Number(value.value)||1};
    if(type==="scroll-up")return {type:"scroll",dir:1};
    if(type==="scroll-down")return {type:"scroll",dir:-1};
    if(type==="dpi-cycle")return {type:"dpi",mode:0};
    if(type==="dpi-up")return {type:"dpi",mode:1};
    if(type==="dpi-down")return {type:"dpi",mode:2};
    if(type==="key")return {type:"key",mods:0,key:parseInt(value.value,16)||0};
    if(type==="macro")return {type:"macro",bank:Number(value.value)||0,mode:1,count:1};
    return {type:"disabled"};
  }
  function renderButtons() {
    const root=$("#buttons-workspace");if(!root)return;
    syncLightingNavigation();
    const entries=supportedLightingEntries().filter(entry=>window.CoreHID.Buttons.isSupported(entry.device));
    if(!entries.length){buttonDevice=null;buttonState=null;root.innerHTML='<div class="lighting-empty"><h3>No compatible mouse connected</h3><p>Connect a supported SinoWealth mouse to configure buttons and macros.</p></div>';return;}
    if(!buttonDevice||!entries.some(e=>e.device===buttonDevice)){buttonDevice=entries[0].device;buttonState=null;macroDraft={bank:0,events:loadMacroDraft(buttonDevice,0)};}
    const selected=entries.findIndex(e=>e.device===buttonDevice);
    const opts=entries.map((e,i)=>'<option value="'+i+'"'+(i===selected?' selected':'')+'>'+escapeHtml(e.device.productName||"Compatible mouse")+'</option>').join("");
    const actions=buttonState?buttonState.actions:[];
    const rows=BUTTON_LABELS.map((name,i)=>{
      const action=actions[i]||{type:"disabled"};
      const selectedType=buttonActionType(action);
      const options=ACTION_TYPES.map(([v,label])=>'<option value="'+v+'"'+(selectedType===v?' selected':'')+'>'+label+'</option>').join("");
      let val=action.type==="mouse"?action.bits:action.type==="key"?action.key.toString(16).padStart(2,"0"):action.type==="macro"?action.bank:1;
      const hint=selectedType==="key"?"HID usage (hex)":selectedType==="macro"?"Macro bank (0–7)":selectedType==="mouse"?"Button bitmask (1=left, 2=right, 4=middle, 8=back, 16=forward)":"Value";
      return '<div class="button-map-row" data-button-row="'+i+'"><strong>'+name+'</strong><select data-button-action>'+options+'</select><label class="button-map-value"><span>'+hint+'</span><input data-button-value value="'+val+'" '+(["key","macro","mouse"].includes(selectedType)?"":"disabled")+'></label></div>';
    }).join("");
    const events=macroDraft.events.map((ev,i)=>'<div class="macro-event"><span>'+(i+1)+'.</span><b>'+({1:"Mouse",5:"Keyboard",6:"Modifier"}[ev.kind]||"Unknown")+' '+(ev.down?"Press":"Release")+'</b><code>0x'+Number(ev.code).toString(16).padStart(2,"0").toUpperCase()+'</code><small>'+ev.delay+' ms</small><button class="quiet-button" data-macro-remove="'+i+'">Remove</button></div>').join("");
    root.innerHTML=
      '<div class="lighting-device-row"><label>Compatible device<select id="buttons-device">'+opts+'</select></label><span class="status-pill good">Ready · auto-connected</span><button class="outline-button" id="buttons-read" '+(buttonBusy?'disabled':'')+'>↻ Read buttons</button></div>'+
      '<div class="lighting-editor"><div class="lighting-editor-head"><div><div class="eyebrow">INPUT MAPPING</div><h2>Button assignments</h2><p>Read the current onboard map, change assignments, then apply.</p></div><div class="category-header-side"><img class="category-mouse-art" src="IMG_2773.png" alt="CoreHID compatible gaming mouse"><span class="protocol-tag">SinoWealth / HID</span></div></div>'+
      (buttonState?'<div class="button-map-list">'+rows+'</div><div class="lighting-actions"><span>Unchanged slots retain their current mapping until Apply.</span><button class="primary-button" id="buttons-apply" '+(buttonBusy?'disabled':'')+'>Apply button map</button></div>':'<p class="performance-note">Read the current button map to load the mouse assignments.</p>')+
      '</div><div class="lighting-editor macro-editor"><div class="lighting-editor-head"><div><div class="eyebrow">ONBOARD MACROS</div><h2>Macro editor</h2><p>Build a sequence manually and write it to one of eight onboard banks.</p></div><span class="protocol-tag">WRITE-ONLY BANKS</span></div>'+
      '<div class="macro-toolbar"><label>Macro bank<select id="macro-bank">'+Array.from({length:8},(_,i)=>'<option value="'+i+'"'+(macroDraft.bank===i?' selected':'')+'>Bank '+(i+1)+'</option>').join("")+'</select></label><span class="performance-note">Drafts are saved in this browser; the mouse does not expose macro-bank readback.</span></div>'+
      '<div class="macro-add-row"><label>Event type<select id="macro-kind"><option value="5">Keyboard key</option><option value="6">Modifier</option><option value="1">Mouse button</option></select></label><label>Code / usage (hex)<input id="macro-code" value="04" maxlength="2"></label><label>Action<select id="macro-down"><option value="1">Press</option><option value="0">Release</option></select></label><label>Delay (ms)<input id="macro-delay" type="number" min="1" max="4095" value="20"></label><button class="outline-button" id="macro-add">＋ Add event</button></div>'+
      '<div class="macro-event-list">'+(events||'<p class="performance-note">No events yet. Add a keyboard, modifier, or mouse event above.</p>')+'</div>'+
      '<div class="lighting-actions"><span id="macro-count">'+macroDraft.events.length+' / 168 events · browser draft</span><button class="primary-button" id="macro-write" '+(!macroDraft.events.length||buttonBusy?'disabled':'')+'>Write macro to mouse</button></div>'+
      '<div class="lighting-footnote">Macro banks cannot be read back. Writing replaces the selected bank. Keep sequences short and test assignments carefully.</div></div>';
    $("#buttons-device",root).addEventListener("change",e=>{buttonDevice=entries[Number(e.target.value)].device;buttonState=null;macroDraft={bank:0,events:[]};renderButtons();});
    $("#buttons-read",root).addEventListener("click",readButtons);
    if(buttonState){
      root.querySelectorAll("[data-button-action]").forEach(sel=>sel.addEventListener("change",()=>{const row=sel.closest("[data-button-row]");const input=$("[data-button-value]",row);const type=sel.value;input.disabled=!["key","macro","mouse"].includes(type);row.querySelector(".button-map-value span").textContent=type==="key"?"HID usage (hex)":type==="macro"?"Macro bank (0–7)":type==="mouse"?"Button bitmask":"Value";}));
      $("#buttons-apply",root).addEventListener("click",applyButtons);
    }
    $("#macro-bank",root).addEventListener("change",e=>{macroDraft.bank=Number(e.target.value);macroDraft.events=loadMacroDraft(buttonDevice,macroDraft.bank);renderButtons();});
    $("#macro-add",root).addEventListener("click",()=>{
      if(macroDraft.events.length>=168){notify("Macro bank is full (168 events).");return;}
      const code=parseInt($("#macro-code",root).value,16),delay=Number($("#macro-delay",root).value);
      if(!Number.isInteger(code)||code<0||code>255||!Number.isInteger(delay)||delay<1||delay>4095){notify("Enter a valid 1-byte hex code and delay from 1–4095 ms.");return;}
      macroDraft.events.push({kind:Number($("#macro-kind",root).value),code,down:$("#macro-down",root).value==="1",delay});
      saveMacroDraft(buttonDevice,macroDraft.bank,macroDraft.events);renderButtons();
    });
    root.querySelectorAll("[data-macro-remove]").forEach(btn=>btn.addEventListener("click",()=>{macroDraft.events.splice(Number(btn.dataset.macroRemove),1);saveMacroDraft(buttonDevice,macroDraft.bank,macroDraft.events);renderButtons();}));
    $("#macro-write",root).addEventListener("click",writeMacro);
  }
  async function readButtons(){
    if(!buttonDevice||buttonBusy)return;buttonBusy=true;renderButtons();
    try{buttonState=await window.CoreHID.Buttons.read(buttonDevice);notify("Button assignments read from the mouse.");}
    catch(error){notify("Button read failed: "+(error.message||"unknown error"));}
    finally{buttonBusy=false;renderButtons();}
  }
  async function applyButtons(){
    if(!buttonDevice||!buttonState||buttonBusy)return;
    const rows=$("#buttons-workspace [data-button-row]");
    const actions=rows.map(row=>actionFromButtonRow(row));
    buttonBusy=true;renderButtons();
    try{await window.CoreHID.Buttons.write(buttonDevice,buttonState,actions);buttonState=await window.CoreHID.Buttons.read(buttonDevice);notify("Button map written and verified.");}
    catch(error){notify("Button write failed: "+(error.message||"unknown error"));}
    finally{buttonBusy=false;renderButtons();}
  }
  async function writeMacro(){
    if(!buttonDevice||!macroDraft.events.length||buttonBusy)return;
    buttonBusy=true;renderButtons();
    try{await window.CoreHID.Buttons.writeMacro(buttonDevice,macroDraft.bank,macroDraft.events);notify("Macro bank "+(macroDraft.bank+1)+" written. It cannot be read back from the mouse.");}
    catch(error){notify("Macro write failed: "+(error.message||"unknown error"));}
    finally{buttonBusy=false;renderButtons();}
  }

  function init() {
    hidManager = new window.CoreHID.HIDManager();
    devices = hidManager.snapshot();

    hidManager.addEventListener("change", () => {
      devices = hidManager.snapshot();
      renderDevices();
      renderLighting();
      renderDpi();
      renderPerformance();
      renderButtons();
    });
    hidManager.addEventListener("inputreport", () => {
      // Deliberately do not redraw the entire device list for every mouse movement.
    });
    hidManager.addEventListener("devicedisconnect", () => notify("A saved HID device was physically disconnected."));

    document.querySelectorAll(".nav-item[data-page]").forEach(button => button.addEventListener("click", () => { navigate(button.dataset.page); if (button.dataset.page === "lighting") renderLighting(); if (button.dataset.page === "dpi") renderDpi(); if (button.dataset.page === "performance") renderPerformance(); if (button.dataset.page === "buttons") renderButtons(); }));
    document.querySelectorAll("[data-goto]").forEach(button => button.addEventListener("click", () => { navigate(button.dataset.goto); if (button.dataset.goto === "lighting") renderLighting(); if (button.dataset.goto === "dpi") renderDpi(); if (button.dataset.goto === "performance") renderPerformance(); if (button.dataset.goto === "buttons") renderButtons(); }));
    $("#connect-main").addEventListener("click", addDevice);
    $("#add-device").addEventListener("click", addDevice);
    $("#refresh-devices").addEventListener("click", refreshDevices);

    const available = hidManager.supported;
    $("#stat-support").textContent = available ? "Ready" : "No";
    $("#support-detail").textContent = available ? "WebHID available in this browser" : "Use HTTPS in a supported Chromium browser";

    renderDevices();
    renderLighting();
    renderDpi();
    renderPerformance();
    renderButtons();
    if (available) {
      hidManager.restore().then(async () => {
        const forgotten = forgottenDevices();
        for (const entry of hidManager.snapshot()) {
          if (forgotten.has(identityKey(entry.device))) await hidManager.forget(entry.device);
        }
        devices = hidManager.snapshot();
        renderDevices();
        renderLighting();
        renderDpi();
        renderPerformance();
        renderButtons();
        const failed = devices.filter(entry => entry.error);
        if (failed.length) notify(failed.length + " HID interface(s) could not auto-connect. See interface details.");
      }).catch(error => {
        notify("Could not restore HID devices: " + (error.message || "unknown error"));
        renderDevices();
        renderLighting();
        renderDpi();
        renderPerformance();
        renderButtons();
      });
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();