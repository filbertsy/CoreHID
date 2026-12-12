(() => {
  "use strict";
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const pages = ["overview","devices","debounce","dpi","buttons","profiles","settings"];
  let devices = [];
  let profiles = [];
  let toastTimer;

  function notify(message) {
    const toast = $("#toast");
    toast.textContent = message;
    toast.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove("show"), 2800);
  }

  function navigate(page) {
    if (!pages.includes(page)) return;
    $$(".page").forEach(el => el.classList.toggle("active-page", el.id === "page-" + page));
    $$(".nav-item[data-page]").forEach(el => el.classList.toggle("active", el.dataset.page === page));
    $("#breadcrumb-current").textContent = page === "dpi" ? "DPI & Sensitivity" : page === "buttons" ? "Button mapping" : page[0].toUpperCase() + page.slice(1);
    window.scrollTo({top:0,behavior:"smooth"});
  }

  function supported() {
    return "hid" in navigator && !!navigator.hid;
  }

  function deviceName(device) {
    const vendor = device.productName && device.productName.trim();
    return vendor || ("HID device " + hex(device.vendorId) + ":" + hex(device.productId));
  }

  function hex(value) {
    return "0x" + Number(value).toString(16).toUpperCase().padStart(4,"0");
  }

  function renderDevices() {
    $("#device-count").textContent = devices.length;
    $("#stat-devices").textContent = devices.length;
    $("#devices-total").textContent = devices.length;
    $("#connection-dot").classList.toggle("connected", devices.length > 0);
    $("#connection-label").textContent = devices.length ? devices.length + " device" + (devices.length === 1 ? "" : "s") + " connected" : "No device connected";
    $("#connection-subtitle").textContent = devices.length ? "Device information is available for inspection." : "Connect a mouse to inspect its capabilities.";
    const list = $("#device-list");
    if (!devices.length) {
      list.innerHTML = '<div class="empty-state"><div class="empty-graphic"><span>⌁</span><i></i></div><h3>No devices discovered</h3><p>Connect a mouse, then choose it in the browser permission window. CoreHID will list the device details it can access.</p><button class="primary-button" id="connect-empty">＋ Connect a device</button><div class="small-note">Your browser may ask you to select a device and approve access.</div></div>';
      $("#connect-empty").addEventListener("click", requestDevice);
      return;
    }
    list.innerHTML = devices.map((device,index) => {
      const collections = (device.collections || []).map((collection,i) => {
        const reports = (collection.inputReports || []).map(r => "Input report ID " + r.reportId + " · " + r.items.length + " item(s)")
          .concat((collection.outputReports || []).map(r => "Output report ID " + r.reportId + " · " + r.items.length + " item(s)"))
          .concat((collection.featureReports || []).map(r => "Feature report ID " + r.reportId + " · " + r.items.length + " item(s)"));
        return "Collection " + i + " · usage page " + hex(collection.usagePage || 0) + " · usage " + hex(collection.usage || 0) + "\n" + (reports.length ? reports.join("\n") : "No report descriptors exposed");
      }).join("\n\n");
      return '<article class="device-card"><div class="device-card-head"><div class="device-symbol">⌁</div><div><div class="device-name">'+escapeHtml(deviceName(device))+'</div><div class="device-sub">USB / HID device · '+(device.opened ? "session open" : "permission granted")+'</div></div><div class="device-actions"><button class="outline-button" data-inspect="'+index+'">Inspect reports</button><button class="outline-button" data-forget="'+index+'">Disconnect</button></div></div><div class="device-details"><div class="detail-cell"><span>VENDOR ID</span><b>'+hex(device.vendorId)+'</b></div><div class="detail-cell"><span>PRODUCT ID</span><b>'+hex(device.productId)+'</b></div><div class="detail-cell"><span>COLLECTIONS</span><b>'+(device.collections || []).length+'</b></div><div class="detail-cell"><span>PRODUCT NAME</span><b>'+escapeHtml(device.productName || "Not reported")+'</b></div></div><details class="collection-list" id="reports-'+index+'"><summary>View HID report descriptor summary</summary><pre>'+escapeHtml(collections || "No collections exposed by this device.")+'</pre></details></article>';
    }).join("");
    $$("[data-inspect]").forEach(button => button.addEventListener("click", () => {
      const detail = $("#reports-" + button.dataset.inspect);
      detail.open = !detail.open;
      button.textContent = detail.open ? "Hide reports" : "Inspect reports";
    }));
    $$("[data-forget]").forEach(button => button.addEventListener("click", async () => {
      const device = devices[Number(button.dataset.forget)];
      try { if (device.opened) await device.close(); } catch (_) {}
      devices = devices.filter(item => item !== device);
      renderDevices();
      notify("Device removed from this CoreHID session. Browser permission may remain granted.");
    }));
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, character => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[character]));
  }

  async function requestDevice() {
    if (!supported()) {
      notify("WebHID is not available in this browser. Try a compatible Chromium-based browser over HTTPS.");
      return;
    }
    try {
      const selected = await navigator.hid.requestDevice({filters:[]});
      for (const device of selected) {
        if (!devices.includes(device)) devices.push(device);
      }
      renderDevices();
      if (selected.length) notify("Device permission granted. Hardware configuration is not enabled yet.");
      else notify("No device selected.");
    } catch (error) {
      if (error && error.name === "NotFoundError") notify("No device selected.");
      else notify("Device access was cancelled or blocked by the browser.");
    }
  }

  async function refreshDevices() {
    if (!supported()) {
      notify("WebHID is not available in this browser.");
      return;
    }
    try {
      const granted = await navigator.hid.getDevices();
      devices = [...new Set([...devices,...granted])];
      renderDevices();
      notify("Device list refreshed.");
    } catch (_) {
      notify("Could not refresh the device list.");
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
    $("#webhid-status").textContent = supported() ? "Available in this browser" : "Not available in this browser";
    $("#webhid-status").classList.toggle("ok",supported());
    if (supported()) {
      navigator.hid.addEventListener("connect",event => {
        if (!devices.includes(event.device)) devices.push(event.device);
        renderDevices();
        notify("A HID device connected.");
      });
      navigator.hid.addEventListener("disconnect",event => {
        devices = devices.filter(device => device !== event.device);
        renderDevices();
        notify("A HID device disconnected.");
      });
      navigator.hid.getDevices().then(granted => {
        devices = [...new Set([...devices,...granted])];
        renderDevices();
      }).catch(() => renderDevices());
    } else {
      renderDevices();
    }
    loadProfiles();
  }

  document.addEventListener("DOMContentLoaded",init);
})();