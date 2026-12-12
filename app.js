(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const pages = ["overview", "devices"];
  let hidManager;
  let devices = [];
  let toastTimer;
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
      const opened = result.filter(entry => entry.state === "connected").length;
      notify(opened + " of " + result.length + " HID interface(s) connected.");
    }));

    $$("[data-disconnect]").forEach(button => button.addEventListener("click", async () => {
      const group = groupedDevices()[Number(button.dataset.disconnect)];
      if (!group) return;
      await Promise.all(group.entries.map(entry => hidManager.disconnect(entry.device)));
      devices = hidManager.snapshot();
      renderDevices();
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
    notify(devices.length ? "Saved device permissions refreshed." : "No previously approved devices found.");
  }

  function init() {
    hidManager = new window.CoreHID.HIDManager();
    devices = hidManager.snapshot();

    hidManager.addEventListener("change", () => {
      devices = hidManager.snapshot();
      renderDevices();
    });
    hidManager.addEventListener("inputreport", () => {
      // Deliberately do not redraw the entire device list for every mouse movement.
    });
    hidManager.addEventListener("devicedisconnect", () => notify("A saved HID device was physically disconnected."));

    $$(".nav-item[data-page]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.page)));
    $$("[data-goto]").forEach(button => button.addEventListener("click", () => navigate(button.dataset.goto)));
    $("#connect-main").addEventListener("click", addDevice);
    $("#add-device").addEventListener("click", addDevice);
    $("#refresh-devices").addEventListener("click", refreshDevices);

    const available = hidManager.supported;
    $("#stat-support").textContent = available ? "Ready" : "No";
    $("#support-detail").textContent = available ? "WebHID available in this browser" : "Use HTTPS in a supported Chromium browser";

    renderDevices();
    if (available) {
      hidManager.restore().then(async () => {
        const forgotten = forgottenDevices();
        for (const entry of hidManager.snapshot()) {
          if (forgotten.has(identityKey(entry.device))) await hidManager.forget(entry.device);
        }
        devices = hidManager.snapshot();
        renderDevices();
      }).catch(() => renderDevices());
    }
  }

  document.addEventListener("DOMContentLoaded", init);
})();