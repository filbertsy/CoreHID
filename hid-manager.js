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

    emitChange(detail = {}) {
      this.dispatchEvent(new CustomEvent("change", { detail: { devices: this.snapshot(), ...detail } }));
    }

    async requestDevices() {
      if (!this.supported) {
        const error = new Error("WebHID requires a supported browser and a secure HTTPS page.");
        error.name = "NotSupportedError";
        throw error;
      }
      // Must be called directly from a user click so the browser can show its permission prompt.
      const selected = await this.hid.requestDevice({ filters: [] });
      const results = [];
      for (const device of selected) {
        results.push(await this.attach(device));
      }
      this.emitChange({ reason: "permission-granted" });
      return results;
    }

    async restore() {
      if (!this.supported) return [];
      const granted = await this.hid.getDevices();
      const results = [];
      for (const device of granted) results.push(await this.attach(device));
      this.emitChange({ reason: "restored" });
      return results;
    }

    async attach(device) {
      let entry = this.entries.get(device);
      if (!entry) {
        entry = {
          device,
          state: "opening",
          error: null,
          inputReportCount: 0,
          lastInputAt: null,
          onInputReport: null
        };
        entry.onInputReport = () => {
          entry.inputReportCount += 1;
          entry.lastInputAt = Date.now();
          this.dispatchEvent(new CustomEvent("inputreport", { detail: { device, count: entry.inputReportCount } }));
        };
        this.entries.set(device, entry);
      }

      if (device.opened) {
        entry.state = "connected";
        entry.error = null;
        this.emitChange({ reason: "already-open" });
        return entry;
      }

      try {
        entry.state = "opening";
        entry.error = null;
        this.emitChange({ reason: "opening" });
        await device.open();
        device.addEventListener("inputreport", entry.onInputReport);
        entry.state = "connected";
      } catch (error) {
        entry.state = "error";
        entry.error = error && error.message ? error.message : "The browser could not open this HID interface.";
      }

      this.emitChange({ reason: "attached" });
      return entry;
    }

    async disconnect(device) {
      const entry = this.entries.get(device);
      if (!entry) return;
      device.removeEventListener("inputreport", entry.onInputReport);
      try {
        if (device.opened) await device.close();
        entry.state = "disconnected";
        entry.error = null;
      } catch (error) {
        entry.state = "error";
        entry.error = error && error.message ? error.message : "Could not close this HID connection.";
      }
      this.entries.delete(device);
      this.emitChange({ reason: "closed" });
    }

    async handleConnect(device) {
      // Only devices previously approved by the user can reach this event.
      await this.attach(device);
      this.dispatchEvent(new CustomEvent("deviceconnect", { detail: { device } }));
    }

    handleDisconnect(device) {
      const entry = this.entries.get(device);
      if (entry) {
        device.removeEventListener("inputreport", entry.onInputReport);
        entry.state = "disconnected";
        this.entries.delete(device);
      }
      this.emitChange({ reason: "physical-disconnect" });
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