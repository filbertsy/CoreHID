(() => {
  "use strict";

  class HIDManager extends EventTarget {
    constructor() {
      super();
      this.entries = new Map();
      this.hid = "hid" in navigator ? navigator.hid : null;
      this.boundConnect = event => this.handleConnect(event.device);
      this.boundDisconnect = event => this.handleDisconnect(event.device);
      if (this.hid) {
        this.hid.addEventListener("connect", this.boundConnect);
        this.hid.addEventListener("disconnect", this.boundDisconnect);
      }
    }

    get supported() {
      return !!this.hid && window.isSecureContext;
    }

    snapshot() {
      return [...this.entries.values()];
    }

    emitChange(reason) {
      this.dispatchEvent(new CustomEvent("change", {
        detail: { devices: this.snapshot(), reason }
      }));
    }

    save(device) {
      let entry = this.entries.get(device);
      if (!entry) {
        entry = {
          device,
          state: device.opened ? "connected" : "saved",
          usbConnected: true,
          error: null,
          inputReportCount: 0,
          lastInputAt: null,
          onInputReport: null
        };
        entry.onInputReport = () => {
          entry.inputReportCount += 1;
          entry.lastInputAt = Date.now();
          this.dispatchEvent(new CustomEvent("inputreport", {
            detail: { device, count: entry.inputReportCount }
          }));
        };
        this.entries.set(device, entry);
      } else {
        entry.usbConnected = true;
        if (device.opened) entry.state = "connected";
      }
      return entry;
    }

    async requestDevices() {
      if (!this.supported) {
        const error = new Error("WebHID requires a supported browser and a secure HTTPS page.");
        error.name = "NotSupportedError";
        throw error;
      }
      // The permission picker is the only manual step. Once granted, open
      // every selected HID interface automatically.
      const selected = await this.hid.requestDevice({ filters: [] });
      const entries = selected.map(device => this.save(device));
      await this.autoConnect(entries);
      this.emitChange("permission-auto-connected");
      return entries;
    }

    async restore() {
      if (!this.supported) return [];
      const granted = await this.hid.getDevices();
      const entries = granted.map(device => this.save(device));
      // Restore open interfaces automatically on every page load.
      await this.autoConnect(entries);
      this.emitChange("permissions-auto-restored");
      return entries;
    }

    async autoConnect(entries = this.snapshot()) {
      const unique = [...new Set(entries.map(entry => entry.device))];
      return Promise.all(unique.map(device => this.connect(device)));
    }

    async connect(device) {
      const entry = this.save(device);
      if (device.opened) {
        entry.state = "connected";
        entry.error = null;
        this.emitChange("already-connected");
        return entry;
      }
      entry.state = "opening";
      entry.error = null;
      this.emitChange("opening");
      try {
        await device.open();
        device.addEventListener("inputreport", entry.onInputReport);
        entry.state = "connected";
      } catch (error) {
        entry.state = "error";
        entry.error = error && error.message ? error.message : "The browser could not open this HID interface.";
      }
      this.emitChange("connected");
      return entry;
    }

    async disconnect(device) {
      const entry = this.entries.get(device);
      if (!entry) return;
      device.removeEventListener("inputreport", entry.onInputReport);
      try {
        if (device.opened) await device.close();
        entry.state = "saved";
        entry.error = null;
      } catch (error) {
        entry.state = "error";
        entry.error = error && error.message ? error.message : "Could not close this HID connection.";
      }
      this.emitChange("disconnected");
      return entry;
    }

    async forget(device) {
      const entry = this.entries.get(device);
      if (!entry) return;
      if (device.opened) {
        try { await device.close(); } catch (_) {}
      }
      device.removeEventListener("inputreport", entry.onInputReport);
      this.entries.delete(device);
      this.emitChange("forgotten");
    }

    handleConnect(device) {
      // Re-open a previously permitted device as soon as it is plugged in.
      const entry = this.entries.get(device) || this.save(device);
      entry.usbConnected = true;
      entry.error = null;
      this.emitChange("physical-connect");
      this.dispatchEvent(new CustomEvent("deviceconnect", { detail: { device } }));
      this.connect(device);
    }

    handleDisconnect(device) {
      const entry = this.entries.get(device);
      if (entry) {
        device.removeEventListener("inputreport", entry.onInputReport);
        entry.state = "saved";
        entry.usbConnected = false;
      }
      this.emitChange("physical-disconnect");
      this.dispatchEvent(new CustomEvent("devicedisconnect", { detail: { device } }));
    }

    destroy() {
      if (!this.hid) return;
      this.hid.removeEventListener("connect", this.boundConnect);
      this.hid.removeEventListener("disconnect", this.boundDisconnect);
      for (const entry of this.entries.values()) {
        entry.device.removeEventListener("inputreport", entry.onInputReport);
      }
    }
  }

  window.CoreHID = window.CoreHID || {};
  window.CoreHID.HIDManager = HIDManager;
})();