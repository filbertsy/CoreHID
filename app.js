(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const pages = ["overview","devices","dpi","lighting","performance","buttons","profiles","settings"];
  let devices = [];
  let profiles = [];
  let toastTimer;
  let hidManager;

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
    $("#breadcrumb-current").textContent = page === "buttons" ? "Buttons & Controls" : page[0].toUpperCase() + page.slice(1);
    window.scrollTo({top:0,behavior:"smooth"});
  }

  function supported() {
    return !!hidManager && hidManager.supported;
  }

  function deviceName(device) {
    return device.productName && device.productName.trim()
      ? device.productName
      : "HID device " + hex(device.vendorId) + ":" + hex(device.productId);
  }

  function hex(value) {
    return "0x" + Number(value).toString(16).toUpperCase().padStart(4,"0");
  }

  function renderDevices() {
    const connectedCount = devices.filter(entry => entry.state === "connected").length;
    $("#device-count").textContent = devices.length;
    $("#stat-devices").textContent = devices.length;
    $("#devices-total").textContent = devices.length;
    $("#connection-dot").classList.toggle("connected", connectedCount > 0);
    $("#connection-label").textContent = connectedCount
      ? connectedCount + " device" + (connectedCount === 1 ? "" : "s") + " connected"
      : devices.length ? "Device permission available" : "No device connected";
    $("#connection-subtitle").textContent = connectedCount
      ? "HID connection open. Device reports can be inspected."
      : devices.length ? "A device is selected but its HID connection is not open." : "Connect a mouse to inspect its capabilities.";

    const list = $("#device-list");
    if (!devices.length) {
      list.innerHTML = '<div class="empty-state"><div class="empty-graphic"><span>⌁</span><i></i></div><h3>No devices discovered</h3><p>Connect a mouse, then choose it in the browser permission window. CoreHID will open the selected HID interface and inspect its exposed capabilities.</p><button class="primary-button" id="connect-empty">＋ Connect a device</button><div class="small-note">Your browser may ask you to select a device and approve access.</div></div>';
      $("#connect-empty").addEventListener("click", requestDevice);
      return;
    }

    list.innerHTML = devices.map((entry,index) => {
      const device = entry.device;
      const collections = (device.collections || []).map((collection,i) => {
        const reports = (collection.inputReports || []).map(r => "Input report ID " + r.reportId + " · " + r.items.length + " item(s)")
          .concat((collection.outputReports || []).map(r => "Output report ID " + r.reportId + " · " + r.items.length + " item(s)"))
          .concat((collection.featureReports || []).map(r => "Feature report ID " + r.reportId + " · " + r.items.length + " item(s)"));
        return "Collection " + i + " · usage page " + hex(collection.usagePage || 0) + " · usage " + hex(collection.usage || 0) + "\n" + (reports.length ? reports.join("\n") : "No report descriptors exposed");
      }).join("\n\n");
      const stateLabel = entry.state === "connected" ? "HID connection open"
        : entry.state === "opening" ? "Opening HID connection"
        : entry.state === "error" ? "Connection error"
        : "Permission granted";
      const errorLine = entry.error ? '<div class="small-note" role="status">'+escapeHtml(entry.error)+'</div>' : "";
      return '<article class="device-card"><div class="device-card-head"><div class="device-symbol">⌁</div><div><div class="device-name">'+escapeHtml(deviceName(device))+'</div><div class="device-sub">'+stateLabel+' · '+(entry.inputReportCount || 0)+' input reports received</div></div><div class="device-actions"><button class="outline-button" data-inspect="'+index+'">Inspect reports</button><button class="outline-button" data-disconnect="'+index+'">Disconnect</button></div></div>'+errorLine+'<div class="device-details"><div class="detail-cell"><span>VENDOR ID</span><b>'+hex(device.vendorId)+'</b></div><div class="detail-cell"><span>PRODUCT ID</span><b>'+hex(device.productId)+'</b></div><div class="detail-cell"><span>COLLECTIONS</span><b>'+(device.collections || []).length+'</b></div><div class="detail-cell"><span>PRODUCT NAME</span><b>'+escapeHtml(device.productName || "Not reported")+'</b></div></div><details class="collection-list" id="reports-'+index+'"><summary>View HID report descriptor summary</summary><pre>'+escapeHtml(collections || "No collections exposed by this device.")+'</pre></details></article>';
    }).join("");

    $$("[data-inspect]").forEach(button => button.addEventListener("click", () => {
      const detail = $("#reports-" + button.dataset.inspect);
      detail.open = !detail.open;
      button.textContent = detail.open ? "Hide reports" : "Inspect reports";
    }));
    $$("[data-disconnect]").forEach(button => button.addEventListener("click", async () => {
      const entry = devices[Number(button.dataset.disconnect)];
      if (!entry) return;
      await hidManager.disconnect(entry.device);
      notify("HID connection closed. Browser permission remains available for next time.");
    }));
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[character]));
  }

  async function requestDevice() {
    if (!supported()) {
      notify("WebHID needs a supported Chromium-based browser and a secure HTTPS page.");
      return;
    }
    try {
      const selected = await hidManager.requestDevices();
      devices = hidManager.snapshot();
      renderDevices();
      if (selected.length) {
        const opened = selected.filter(entry => entry.state === "connected").length;
        notify(opened + " of " + selected.length + " selected HID interface(s) opened.");
      } else {
        notify("No device selected.");
      }
    } catch (error) {
      if (error && error.name === "NotFoundError") notify("No device selected.");
      else if (error && error.name === "NotSupportedError") notify(error.message);
      else if (error && error.name === "SecurityError") notify("The browser blocked HID access. Check site permissions and HTTPS.");
      else notify("Could not open the selected HID device: " + (error && error.message ? error.message : "unknown error"));
      devices = hidManager.snapshot();
      renderDevices();
    }
  }

  async function refreshDevices() {
    if (!supported()) {
      notify("WebHID is unavailable here. Use a supported browser over HTTPS.");
      return;
    }
    try {
      await hidManager.restore();
      devices = hidManager.snapshot();
      renderDevices();
      notify(devices.length ? "Previously approved devices restored." : "No previously approved devices found.");
    } catch (error) {
      notify("Could not restore devices: " + (error && error.message ? error.message : "unknown error"));
    }
  }

  function loadProfiles() {
    try { profiles = JSON.parse(localStorage.getItem("corehid-profiles") || "[]"); }
    catch (_) { profiles = []; }
    renderProfiles();
  }

  function renderProfiles() {
    $("#stat-profiles").textContent = profiles.length;
    const list = $("#profile-list");
    if (!profiles.length) {
      list.innerHTML = '<div class="empty-profile"><span>▤</span><strong>No profiles yet</strong><p>Create a profile to start organizing your configurations.</p></div>';
      return;
    }
    list.innerHTML = profiles.map((profile,index) => '<article class="profile-item"><strong>'+escapeHtml(profile.name)+'</strong><p>'+escapeHtml(profile.description || "No description provided.")+'</p><small>LOCAL PROFILE · '+new Date(profile.createdAt).toLocaleDateString()+'</small><div style="text-align:right;margin-top:10px"><button class="outline-button" data-delete-profile="'+index+'">Delete</button></div></article>').join("");
    $$("[data-delete-profile]").forEach(button => button.addEventListener("click", () => {
      profiles.splice(Number(button.dataset.deleteProfile),1);
      saveProfiles();
      notify("Profile deleted.");
    }));
  }

  function saveProfiles() {
    try {
      localStorage.setItem("corehid-profiles",JSON.stringify(profiles));
      renderProfiles();
    } catch (_) { notify("Browser storage is unavailable. Profile was not saved."); }
  }

  function openProfileDialog() {
    const dialog = $("#profile-dialog");
    if (typeof dialog.showModal === "function") dialog.showModal();
    else notify("Your browser does not support the profile dialog.");
    $("#profile-name").focus();
  }

  function init() {
    hidManager = new window.CoreHID.HIDManager();
    devices = hidManager.snapshot();
    hidManager.addEventListener("change", () => {
      devices = hidManager.snapshot();
      renderDevices();
    });
    hidManager.addEventListener("deviceconnect", () => notify("An approved HID device became available."));
    hidManager.addEventListener("devicedisconnect", () => notify("A HID device was physically disconnected."));
    hidManager.addEventListener("inputreport", () => {
      // Input report payloads are intentionally not logged or stored.
      devices = hidManager.snapshot();
      renderDevices();
    });

    $$(".nav-item[data-page]").forEach(button => button.addEventListener("click",() => navigate(button.dataset.page)));
    $$("[data-goto]").forEach(button => button.addEventListener("click",() => navigate(button.dataset.goto)));
    ["connect-main","connect-devices"].forEach(id => $("#"+id).addEventListener("click",requestDevice));
    $("#refresh-devices").addEventListener("click",refreshDevices);
    $("#new-profile").addEventListener("click",openProfileDialog);
    $("#profile-form").addEventListener("submit",event => {
      event.preventDefault();
      const name = $("#profile-name").value.trim();
      if (!name) return;
      profiles.push({name,description:$("#profile-description").value.trim(),createdAt:new Date().toISOString()});
      saveProfiles();
      $("#profile-dialog").close();
      $("#profile-form").reset();
      notify("Profile created and saved locally.");
    });

    $("#webhid-status").textContent = supported() ? "Available in this browser" : "Unavailable — use HTTPS in a supported Chromium browser";
    $("#webhid-status").classList.toggle("ok",supported());
    renderDevices();
    if (supported()) {
      hidManager.restore().then(() => {
        devices = hidManager.snapshot();
        renderDevices();
      }).catch(() => renderDevices());
    }
    loadProfiles();
  }

  document.addEventListener("DOMContentLoaded",init);
})();