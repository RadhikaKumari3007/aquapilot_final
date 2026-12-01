/**
 * AquaPilot Citizen Connect — Public Complaint Submission & Tracking Controller
 * Standalone Vanilla JS + Leaflet.js (no access to internal engineering routes)
 */

class CitizenPortal {
  constructor() {
    this.apiBase = window.location.hostname === "127.0.0.1" && window.location.port === "8000"
      ? ""
      : "http://127.0.0.1:8000";
    this.map = null;
    this.marker = null;
    this.defaultLat = 12.333285;
    this.defaultLon = 76.612560;
    this.init();
  }

  async init() {
    this.bindTabs();
    this.bindFormEvents();
    this.bindTrackEvents();
    await this.loadGeoContext();
    this.initMap();
    this.setCoords(this.defaultLat, this.defaultLon, false);

    // Support direct ?track=CMP-... or ?tab=track query params
    const params = new URLSearchParams(window.location.search);
    const trackCode = params.get("track");
    const tabParam = params.get("tab");
    if (trackCode) {
      document.getElementById("trackComplaintCode").value = trackCode;
      this.switchTab("track");
    } else if (tabParam === "track") {
      this.switchTab("track");
    }
  }

  bindTabs() {
    const subBtn = document.getElementById("tabSubmitReportBtn");
    const trkBtn = document.getElementById("tabTrackStatusBtn");
    subBtn.addEventListener("click", () => this.switchTab("submit"));
    trkBtn.addEventListener("click", () => this.switchTab("track"));
  }

  switchTab(tab) {
    const subSec = document.getElementById("citizenSubmitSection");
    const trkSec = document.getElementById("citizenTrackSection");
    const subBtn = document.getElementById("tabSubmitReportBtn");
    const trkBtn = document.getElementById("tabTrackStatusBtn");

    if (tab === "track") {
      subSec.style.display = "none";
      trkSec.style.display = "block";
      subBtn.classList.remove("active");
      trkBtn.classList.add("active");
    } else {
      trkSec.style.display = "none";
      subSec.style.display = "block";
      trkBtn.classList.remove("active");
      subBtn.classList.add("active");
      if (this.map) setTimeout(() => this.map.invalidateSize(), 60);
    }
  }

  async loadGeoContext() {
    try {
      const res = await fetch(`${this.apiBase}/api/public/geo/context`);
      if (res.ok) {
        const data = await res.json();
        if (typeof data.center_lat === "number" && typeof data.center_lon === "number") {
          this.defaultLat = data.center_lat;
          this.defaultLon = data.center_lon;
        }
        if (data.service_area) {
          document.getElementById("citizenServiceAreaText").textContent = `Public Service Area: ${data.service_area}`;
        }
      }
    } catch (e) {
      console.warn("Public geo context unavailable:", e);
    }
  }

  initMap() {
    this.map = L.map("citizenMap").setView([this.defaultLat, this.defaultLon], 15);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap contributors",
      maxZoom: 19,
    }).addTo(this.map);

    this.marker = L.marker([this.defaultLat, this.defaultLon], { draggable: true }).addTo(this.map);
    this.marker.bindPopup("Selected Issue Location (drag or click map to adjust)").openPopup();

    this.marker.on("dragend", () => {
      const ll = this.marker.getLatLng();
      this.setCoords(ll.lat, ll.lng, false);
    });

    this.map.on("click", (e) => {
      this.setCoords(e.latlng.lat, e.latlng.lng, false);
    });
  }

  setCoords(lat, lon, pan = true) {
    const la = Number(lat).toFixed(6);
    const lo = Number(lon).toFixed(6);
    document.getElementById("cmpLat").value = la;
    document.getElementById("cmpLon").value = lo;
    if (this.marker) {
      this.marker.setLatLng([Number(la), Number(lo)]);
    }
    if (pan && this.map) {
      this.map.setView([Number(la), Number(lo)], 16);
    }
  }

  bindFormEvents() {
    const scopeSel = document.getElementById("cmpScope");
    const hhGroup = document.getElementById("cmpHouseholdsCountGroup");
    scopeSel.addEventListener("change", () => {
      hhGroup.style.display = scopeSel.value === "multiple" ? "block" : "none";
    });

    const latInp = document.getElementById("cmpLat");
    const lonInp = document.getElementById("cmpLon");
    [latInp, lonInp].forEach((inp) => {
      inp.addEventListener("change", () => {
        const la = parseFloat(latInp.value);
        const lo = parseFloat(lonInp.value);
        if (!Number.isNaN(la) && !Number.isNaN(lo)) {
          this.setCoords(la, lo, true);
        }
      });
    });

    document.getElementById("cmpPhoto").addEventListener("change", (e) => {
      const file = e.target.files[0];
      const prev = document.getElementById("cmpPhotoPreview");
      if (!file) {
        prev.style.display = "none";
        return;
      }
      const reader = new FileReader();
      reader.onload = () => {
        prev.src = reader.result;
        prev.style.display = "block";
      };
      reader.readAsDataURL(file);
    });

    document.getElementById("citizenAddrSearchBtn").addEventListener("click", () => this.searchAddress());
    document.getElementById("citizenAddrSearchInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        this.searchAddress();
      }
    });

    document.getElementById("citizenUseGpsBtn").addEventListener("click", () => {
      if (!navigator.geolocation) {
        this.showSubmitError("Geolocation is not supported by your browser.");
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          this.setCoords(pos.coords.latitude, pos.coords.longitude, true);
          this.hideSubmitError();
        },
        () => {
          this.showSubmitError("Could not retrieve GPS location. Please click directly on the map or search an address.");
        }
      );
    });

    document.getElementById("citizenComplaintForm").addEventListener("submit", (e) => this.handleSubmit(e));
    document.getElementById("goTrackReceiptBtn").addEventListener("click", () => {
      const code = document.getElementById("receiptCode").textContent.trim();
      const pin = document.getElementById("receiptPin").textContent.trim();
      document.getElementById("trackComplaintCode").value = code;
      document.getElementById("trackVerificationCode").value = pin;
      this.switchTab("track");
      this.performTrackLookup();
    });
  }

  async searchAddress() {
    const q = document.getElementById("citizenAddrSearchInput").value.trim();
    const resBox = document.getElementById("citizenAddrResults");
    if (!q) {
      resBox.style.display = "none";
      return;
    }
    try {
      const res = await fetch(`${this.apiBase}/api/public/geo/context?q=${encodeURIComponent(q)}`);
      if (!res.ok) return;
      const data = await res.json();
      const items = data.search_results || [];
      if (!items.length) {
        resBox.innerHTML = `<div class="search-item" style="color:var(--muted);">No matching address found. Please drop the pin directly on the map.</div>`;
        resBox.style.display = "block";
        return;
      }
      resBox.innerHTML = items.map((it, idx) => `
        <div class="search-item" data-idx="${idx}">
          📍 ${this.escapeHtml(it.display_name || it.location_name || q)}
        </div>
      `).join("");
      resBox.style.display = "block";
      resBox.querySelectorAll(".search-item").forEach((el) => {
        el.addEventListener("click", () => {
          const item = items[Number(el.dataset.idx)];
          if (item) {
            this.setCoords(item.lat, item.lon, true);
            document.getElementById("cmpAddress").value = item.display_name || item.location_name || q;
            resBox.style.display = "none";
          }
        });
      });
    } catch (e) {
      console.warn("Address search failed:", e);
    }
  }

  showSubmitError(msg) {
    const box = document.getElementById("submitErrorBox");
    box.textContent = msg;
    box.style.display = "block";
  }

  hideSubmitError() {
    document.getElementById("submitErrorBox").style.display = "none";
  }

  async handleSubmit(e) {
    e.preventDefault();
    this.hideSubmitError();
    const btn = document.getElementById("submitCitizenComplaintBtn");
    btn.disabled = true;
    btn.textContent = "Submitting Report...";

    try {
      const fd = new FormData();
      fd.append("category", document.getElementById("cmpCategory").value);
      fd.append("description", document.getElementById("cmpDescription").value.trim());
      fd.append("latitude", document.getElementById("cmpLat").value);
      fd.append("longitude", document.getElementById("cmpLon").value);
      fd.append("address_text", document.getElementById("cmpAddress").value.trim());
      fd.append("started_at", document.getElementById("cmpStartedAt").value);
      const scope = document.getElementById("cmpScope").value;
      fd.append("household_scope", scope);
      fd.append("affected_households_est", scope === "multiple" ? document.getElementById("cmpHouseholdsEst").value : "1");
      fd.append("contact_name", document.getElementById("cmpContactName").value.trim());
      fd.append("contact_phone", document.getElementById("cmpContactPhone").value.trim());
      fd.append("contact_email", document.getElementById("cmpContactEmail").value.trim());

      const photoInput = document.getElementById("cmpPhoto");
      if (photoInput.files && photoInput.files[0]) {
        fd.append("photo", photoInput.files[0]);
      }

      const res = await fetch(`${this.apiBase}/api/public/complaints`, {
        method: "POST",
        body: fd,
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Unable to submit complaint. Please check fields.");
      }

      document.getElementById("receiptCode").textContent = data.complaint_code;
      document.getElementById("receiptPin").textContent = data.verification_code;

      const chans = (data.notification && data.notification.channels) || [];
      const notifTxt = chans.map((c) => `${c.channel}: ${c.delivery_status} (${c.provider_message})`).join(" | ");
      document.getElementById("receiptNotificationSummary").textContent =
        `Status: ${data.complaint_status} · Priority: ${data.priority}${data.cluster_alert ? " · Cluster notice flagged" : ""} | Delivery Log: ${notifTxt}`;
      document.getElementById("complaintReceiptBox").style.display = "block";
      document.getElementById("citizenComplaintForm").reset();
      document.getElementById("cmpPhotoPreview").style.display = "none";
      this.setCoords(this.defaultLat, this.defaultLon, false);
    } catch (err) {
      this.showSubmitError(err.message);
    } finally {
      btn.disabled = false;
      btn.textContent = "💧 Submit Water Problem Report";
    }
  }

  bindTrackEvents() {
    document.getElementById("citizenTrackForm").addEventListener("submit", (e) => {
      e.preventDefault();
      this.performTrackLookup();
    });
  }

  async performTrackLookup() {
    const errBox = document.getElementById("trackErrorBox");
    const card = document.getElementById("trackResultCard");
    errBox.style.display = "none";

    const code = document.getElementById("trackComplaintCode").value.trim();
    const pin = document.getElementById("trackVerificationCode").value.trim();
    const contact = document.getElementById("trackContactVerify").value.trim();

    if (!code) return;
    if (!pin && !contact) {
      errBox.textContent = "Please enter either your Verification Code or registered phone/email.";
      errBox.style.display = "block";
      return;
    }

    try {
      const qs = new URLSearchParams({ complaint_code: code });
      if (pin) qs.set("verification_code", pin);
      if (contact) qs.set("contact", contact);

      const res = await fetch(`${this.apiBase}/api/public/complaints/track?${qs.toString()}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.detail || "Unable to retrieve complaint status.");
      }

      document.getElementById("trkTitle").textContent = `${data.complaint_code} — ${data.category_label}`;
      document.getElementById("trkMeta").textContent = `Submitted: ${data.created_at ? new Date(data.created_at).toLocaleString() : "--"} · Affected households: ${data.affected_households_est || 1}`;
      document.getElementById("trkStatusBadge").textContent = data.status;

      const prioBadge = document.getElementById("trkPriorityBadge");
      prioBadge.textContent = `${data.priority} Priority`;
      prioBadge.className = `badge ${data.priority === "High" ? "badge-high" : (data.priority === "Medium" ? "badge-medium" : "badge-normal")}`;

      const stages = ["New", "Under Investigation", "Assigned", "Work in Progress", "Awaiting Verification", "Resolved", "Closed"];
      const activeIdx = Math.max(0, stages.indexOf(data.status));
      document.getElementById("trkStepper").innerHTML = stages.map((st, i) => {
        const cls = i < activeIdx ? "done" : (i === activeIdx ? "active" : "");
        return `<span class="step-chip ${cls}">${i < activeIdx ? "✓ " : ""}${st}</span>`;
      }).join("");

      document.getElementById("trkDesc").textContent = data.description;
      document.getElementById("trkLocation").textContent = `${data.address_text || "Pinned Map Location"} (${Number(data.latitude).toFixed(5)}, ${Number(data.longitude).toFixed(5)})`;
      document.getElementById("trkEngineer").textContent = data.engineer_assigned
        ? `Assigned (${data.assigned_engineer_first_name || "Field Crew"}) — Work Order Status: ${data.work_order_status || "Assigned"}`
        : "Not yet assigned";

      const resRow = document.getElementById("trkResolutionRow");
      if (data.resolution_summary) {
        document.getElementById("trkResolution").textContent = data.resolution_summary;
        resRow.style.display = "block";
      } else {
        resRow.style.display = "none";
      }

      document.getElementById("trkTimeline").innerHTML = (data.timeline || []).map((t) => `
        <li>
          <strong>${this.escapeHtml(t.status || t.event_type)}</strong>
          <small style="color:var(--muted);">(${t.created_at ? new Date(t.created_at).toLocaleString() : ""})</small>
          <div>${this.escapeHtml(t.note || "")}</div>
        </li>
      `).join("");

      document.getElementById("trkNotifications").innerHTML = (data.notifications || []).map((n) => `
        <div style="margin-bottom:4px;">
          • <strong>[${this.escapeHtml(n.channel.toUpperCase())}]</strong> ${this.escapeHtml(n.event_name)}:
          <span style="font-weight:600;">${this.escapeHtml(n.delivery_status)}</span>
          — <span style="color:var(--muted);">${this.escapeHtml(n.provider_message || "")}</span>
        </div>
      `).join("") || "No notification entries recorded.";

      card.style.display = "block";
    } catch (err) {
      card.style.display = "none";
      errBox.textContent = err.message;
      errBox.style.display = "block";
    }
  }

  escapeHtml(str) {
    if (!str) return "";
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }
}

window.addEventListener("DOMContentLoaded", () => {
  window.citizenPortal = new CitizenPortal();
});
