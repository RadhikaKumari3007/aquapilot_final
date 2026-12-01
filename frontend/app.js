/**
 * AquaPilot — Simulate. Compare. Decide.
 * Frontend Application Controller (Vanilla JS)
 */

class AquaPilotApp {
  constructor() {
    this.apiBase = window.location.hostname === "127.0.0.1" && window.location.port === "8000"
      ? ""
      : "http://127.0.0.1:8000";

    this.state = {
      isConnected: false,
      activeNetwork: null,
      networkElements: null,
      monitoringActive: false,
      monitoringTimer: null,
      pressureChart: null,
      flowChart: null,
      activeScenarioId: null,
      lastDetection: null,
      candidates: [],
      incidents: [],
      engineers: [],
      workOrders: [],
      facilities: [],
      authToken: sessionStorage.getItem("aquapilot_token") || null,
      complaints: [],
      complaintSummary: {},
      complaintClusters: [],
      selectedComplaintId: null,
      selectedComplaintDetail: null,
      currentUser: null,
      currentPortal: null,
      engineerWorkOrders: [],
      engineerFilter: "all",
      mapFilterType: "All",
      showMapLabels: true,
      selectedMapNodeId: null,
      selectedMapPipeId: null,
      selectedElement: null,
      mapZoom: 1,
      mapPan: { x: 0, y: 0 },
      mapLayers: {
        roadsBuildings: true,
        pipesJunctions: true,
        nodeIds: true,
        pipeIds: true,
        valvesPumpsSensors: true,
        criticalFacilities: true,
        affectedAreas: true,
        simulatedAllocations: false,
      },
      selectedLocation: {
        location_name: "Vijayanagar, Mysuru, Karnataka, India",
        lat: 12.333285,
        lon: 76.612560,
        coord_mode: "auto",
        epsg: null,
        scale: null,
        rotation: 0,
      },
      realGeoFeatures: null,
      realGeoBboxKey: null,
      baseLayerKey: "osm",
      googleMapsApiKey: localStorage.getItem("aquapilot_gmaps_key") || "",
      googleTileTemplate: null,
      decisionNodeComparisons: [],
      decisionStrategies: [],
      activeDecisionStratIdx: 2,
      leafletMaps: {},
      leafletBaseLayers: {},
      leafletGeoGroups: {},
      leafletOverlayGroups: {},
      leafletBounds: {},
      leafletNetworkKey: {},
      authNotifInitialized: false,
      authNotifKnownIds: new Set(),
      authNotifSeenIds: new Set(JSON.parse(sessionStorage.getItem("aquapilot_auth_seen_cmps") || "[]")),
      authNotifComplaints: [],
      engNotifInitializedFor: null,
      engNotifKnownIds: new Set(),
      engNotifSeenIds: new Set(),
      investigatingComplaintId: null,
      investigatingComplaintCode: null,
      authSessionExpiredNotified: false,
    };

    this.init();
  }

  async init() {
    this.bindPortalAuthEvents();
    this.bindNavigation();
    this.bindNetworkEvents();
    this.bindMapControls();
    this.bindFacilityModalEvents();
    this.bindMonitoringEvents();
    this.bindBurstEvents();
    this.bindDecisionEvents();
    this.bindIncidentEvents();
    this.bindComplaintEvents();
    this.bindEngineerEvents();
    this.bindNotificationEvents();
    this.bindPerformanceEvents();
    this.initCharts();

    // Check backend health & initial data
    await this.checkBackendHealth();
    this.checkInitialSession();

    // Start runtime live synchronization loop (polls every 2.5s for live updates)
    this.startRuntimeLiveSync();

    // Immediately refresh active portal data when returning to this browser tab
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && this.state.currentPortal === "authority") {
        this.loadComplaints(true);
        this.loadIncidents(true);
        this.loadWorkOrders(true);
      } else if (!document.hidden && this.state.currentPortal === "engineer") {
        this.loadEngineerPortalData(true);
      }
    });

    // Health poll every 10 seconds
    setInterval(() => this.checkBackendHealth(), 10000);
  }

  // ==========================================
  // Health & System Connection
  // ==========================================
  async checkBackendHealth() {
    try {
      const res = await fetch(`${this.apiBase}/api/health`);
      if (res.ok) {
        const data = await res.json();
        this.state.isConnected = true;
        this.updateHealthUI(true, data.wntr_version);
      } else {
        this.state.isConnected = false;
        this.updateHealthUI(false);
      }
    } catch (err) {
      this.state.isConnected = false;
      this.updateHealthUI(false);
    }
  }

  updateHealthUI(isOnline, wntrVersion = "") {
    const statusEl = document.getElementById("backendStatus");
    const badgeEl = document.getElementById("wntrBadge");
    if (!statusEl || !badgeEl) return;

    if (isOnline) {
      statusEl.innerHTML = `<span class="status-indicator-dot online"></span><span class="status-text">Backend Connected</span>`;
      badgeEl.textContent = `WNTR Engine: v${wntrVersion || "1.5.0"} (Active)`;
    } else {
      statusEl.innerHTML = `<span class="status-indicator-dot offline"></span><span class="status-text">Backend Disconnected</span>`;
      badgeEl.textContent = "WNTR Engine: Offline";
    }
  }

  // ==========================================
  // Dual-Portal Authentication & Session Management
  // ==========================================
  checkInitialSession() {
    const savedUser = sessionStorage.getItem("aquapilot_user");
    const savedPortal = sessionStorage.getItem("aquapilot_portal");
    const savedToken = sessionStorage.getItem("aquapilot_token");
    if (savedUser && savedPortal && savedToken) {
      try {
        const parsed = JSON.parse(savedUser);
        this.state.authToken = savedToken;
        this.setSession(parsed, savedPortal, false);
        return;
      } catch (e) {
        console.warn("Invalid session cache:", e);
      }
    }
    sessionStorage.removeItem("aquapilot_user");
    sessionStorage.removeItem("aquapilot_portal");
    sessionStorage.removeItem("aquapilot_token");
    this.state.authToken = null;
    // Default to portal login screen if not authenticated
    this.showLoginPortal();
  }

  showLoginPortal() {
    const loginScreen = document.getElementById("portalLoginScreen");
    const centralDashboard = document.getElementById("centralCommandDashboard");
    const engineerPortal = document.getElementById("engineerDashboardPortal");

    if (centralDashboard) centralDashboard.style.display = "none";
    if (engineerPortal) engineerPortal.style.display = "none";
    if (loginScreen) loginScreen.style.display = "flex";
  }

  setSession(user, portalType, persist = true) {
    this.state.currentUser = user;
    this.state.currentPortal = portalType;

    if (persist) {
      sessionStorage.setItem("aquapilot_user", JSON.stringify(user));
      sessionStorage.setItem("aquapilot_portal", portalType);
    }

    const loginScreen = document.getElementById("portalLoginScreen");
    const centralDashboard = document.getElementById("centralCommandDashboard");
    const engineerPortal = document.getElementById("engineerDashboardPortal");

    if (portalType === "authority") {
      if (loginScreen) loginScreen.style.display = "none";
      if (engineerPortal) engineerPortal.style.display = "none";
      if (centralDashboard) centralDashboard.style.display = "flex";

      // Load Central Command operational data
      this.loadActiveNetwork();
      this.fetchReadings();
      this.loadFacilities();
      this.loadIncidents();
      this.loadComplaints();
      this.loadEngineers();
      this.loadWorkOrders();
    } else if (portalType === "engineer") {
      if (loginScreen) loginScreen.style.display = "none";
      if (centralDashboard) centralDashboard.style.display = "none";
      if (engineerPortal) engineerPortal.style.display = "flex";

      // Update engineer profile badge & header
      const nameEl = document.getElementById("engProfileName");
      const specEl = document.getElementById("engProfileSpecialty");
      const statusEl = document.getElementById("engStatusBadge");
      if (nameEl) nameEl.textContent = user.name || "Sarah Connor";
      if (specEl) specEl.textContent = user.specialty || "Field Specialist";
      if (statusEl) statusEl.textContent = user.status || "Available";

      // Load work orders assigned to this engineer
      this.loadEngineerPortalData();
    }
  }

  authHeaders(extra = {}) {
    const hdrs = { ...extra };
    if (this.state.authToken) {
      hdrs["Authorization"] = `Bearer ${this.state.authToken}`;
    }
    return hdrs;
  }

  _handleUnauthorized(msg = "Session expired or server restarted. Please sign in again.") {
    sessionStorage.removeItem("aquapilot_user");
    sessionStorage.removeItem("aquapilot_portal");
    sessionStorage.removeItem("aquapilot_token");
    this.state.authToken = null;
    this.state.currentUser = null;
    this.state.currentPortal = null;
    this.state.authNotifInitialized = false;
    this.state.engNotifInitializedFor = null;
    this.showLoginPortal();
    if (!this.state.authSessionExpiredNotified) {
      this.state.authSessionExpiredNotified = true;
      this.showToast(msg, "warning");
    }
  }

  logout() {
    sessionStorage.removeItem("aquapilot_user");
    sessionStorage.removeItem("aquapilot_portal");
    sessionStorage.removeItem("aquapilot_token");
    this.state.authToken = null;
    this.state.currentUser = null;
    this.state.currentPortal = null;
    this.state.authNotifInitialized = false;
    this.state.engNotifInitializedFor = null;
    this.showLoginPortal();
    this.showToast("Logged out successfully.", "info");
  }

  async loginPortal(portalType, username, password) {
    try {
      const res = await fetch(`${this.apiBase}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          portal_type: portalType,
          username: String(username),
          password: password,
        }),
      });

      if (!res.ok) {
        const err = await res.json();
        this.showToast(err.detail || "Authentication failed", "error");
        return;
      }

      const data = await res.json();
      if (data.success) {
        this.state.authSessionExpiredNotified = false;
        if (data.access_token) {
          this.state.authToken = data.access_token;
          sessionStorage.setItem("aquapilot_token", data.access_token);
        }
        this.setSession(data.user, data.portal_type, true);
        this.showToast(data.message, "success");
      } else {
        this.showToast(data.message || "Login failed", "error");
      }
    } catch (err) {
      this.showToast("Failed to connect to authentication service.", "error");
    }
  }

  bindPortalAuthEvents() {
    const tabAuth = document.getElementById("tabAuthorityLogin");
    const tabEng = document.getElementById("tabEngineerLogin");
    const formAuth = document.getElementById("authorityLoginForm");
    const formEng = document.getElementById("engineerLoginForm");

    if (tabAuth && tabEng && formAuth && formEng) {
      tabAuth.addEventListener("click", () => {
        tabAuth.classList.add("active");
        tabEng.classList.remove("active");
        formAuth.style.display = "block";
        formEng.style.display = "none";
      });

      tabEng.addEventListener("click", () => {
        tabEng.classList.add("active");
        tabAuth.classList.remove("active");
        formEng.style.display = "block";
        formAuth.style.display = "none";
      });
    }

    if (formAuth) {
      formAuth.addEventListener("submit", (e) => {
        e.preventDefault();
        const username = document.getElementById("authUsernameInput").value;
        const password = document.getElementById("authPasswordInput").value;
        this.loginPortal("authority", username, password);
      });
    }

    if (formEng) {
      formEng.addEventListener("submit", (e) => {
        e.preventDefault();
        const engineerId = document.getElementById("engineerSelectLogin").value;
        const password = document.getElementById("engPasswordInput").value;
        this.loginPortal("engineer", engineerId, password);
      });
    }

    // Switch portal & logout buttons
    const switchPortalBtn = document.getElementById("switchPortalBtn");
    if (switchPortalBtn) {
      switchPortalBtn.addEventListener("click", () => {
        this.showLoginPortal();
      });
    }

    const engSwitchPortalBtn = document.getElementById("engSwitchPortalBtn");
    if (engSwitchPortalBtn) {
      engSwitchPortalBtn.addEventListener("click", () => {
        this.showLoginPortal();
      });
    }

    const engLogoutBtn = document.getElementById("engLogoutBtn");
    if (engLogoutBtn) {
      engLogoutBtn.addEventListener("click", () => {
        this.logout();
      });
    }

    const engRefreshBtn = document.getElementById("engRefreshBtn");
    if (engRefreshBtn) {
      engRefreshBtn.addEventListener("click", () => {
        this.loadEngineerPortalData();
        this.showToast("Assigned work orders synchronized.", "info");
      });
    }

    // Engineer filter buttons
    document.querySelectorAll(".eng-filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".eng-filter-btn").forEach(b => b.classList.remove("active"));
        btn.classList.add("active");
        this.state.engineerFilter = btn.getAttribute("data-filter") || "all";
        this.renderEngineerOrders(this.state.engineerWorkOrders, this.state.engineerFilter);
      });
    });
  }

  // ==========================================
  // Navigation
  // ==========================================
  bindNavigation() {
    const navItems = document.querySelectorAll(".nav-item");
    navItems.forEach((btn) => {
      btn.addEventListener("click", () => {
        const sectionId = btn.getAttribute("data-section");
        this.switchSection(sectionId);
      });
    });

    const refreshBtn = document.getElementById("refreshBtn");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => {
        this.checkBackendHealth();
        this.loadActiveNetwork();
        this.loadIncidents();
        this.loadComplaints();
        this.loadWorkOrders();
        this.showToast("Data refreshed from digital twin backend.", "info");
      });
    }
  }

  switchSection(sectionId) {
    document.querySelectorAll(".nav-item").forEach((btn) => {
      if (btn.getAttribute("data-section") === sectionId) {
        btn.classList.add("active");
      } else {
        btn.classList.remove("active");
      }
    });

    document.querySelectorAll(".view-section").forEach((sec) => {
      if (sec.id === `section-${sectionId}`) {
        sec.classList.add("active");
      } else {
        sec.classList.remove("active");
      }
    });

    // If switching to monitoring, resize charts
    if (sectionId === "monitoring") {
      if (this.state.pressureChart) this.state.pressureChart.resize();
      if (this.state.flowChart) this.state.flowChart.resize();
    } else if (sectionId === "network" && this.state.networkElements) {
      setTimeout(() => this.renderNetworkSchematic(this.state.networkElements, "networkMap", null, true), 30);
    } else if (sectionId === "burst" && this.state.networkElements) {
      setTimeout(() => this.renderNetworkSchematic(this.state.networkElements, "burstLiveMap", null, true), 30);
    } else if (sectionId === "decision" && this.state.networkElements) {
      const strat = (this.state.decisionStrategies || [])[this.state.activeDecisionStratIdx] || null;
      setTimeout(() => this.renderNetworkSchematic(this.state.networkElements, "decisionStrategyMap", strat, true), 30);
    } else if (sectionId === "complaints") {
      this.loadComplaints().then(() => {
        if (this.state.networkElements) {
          setTimeout(() => this.renderNetworkSchematic(this.state.networkElements, "complaintsGisMap", null, true), 40);
        }
      });
    }
  }

  // ==========================================
  // Network Module
  // ==========================================
  _syncLocationInputsFromState() {
    const loc = this.state.selectedLocation;
    const nameEl = document.getElementById("confirmedLocationName");
    const coordsEl = document.getElementById("confirmedLocationCoords");
    const latIn = document.getElementById("anchorLatInput");
    const lonIn = document.getElementById("anchorLonInput");
    const modeIn = document.getElementById("crsModeSelect");
    const epsgIn = document.getElementById("crsEpsgInput");
    const scaleIn = document.getElementById("coordScaleInput");
    const rotIn = document.getElementById("coordRotationInput");

    if (nameEl) nameEl.textContent = loc.location_name;
    if (coordsEl) coordsEl.textContent = `Anchor: ${Number(loc.lat).toFixed(4)}°N, ${Number(loc.lon).toFixed(4)}°E`;
    if (latIn) latIn.value = Number(loc.lat).toFixed(6);
    if (lonIn) lonIn.value = Number(loc.lon).toFixed(6);
    if (modeIn && loc.coord_mode) modeIn.value = loc.coord_mode;
    if (epsgIn && loc.epsg) epsgIn.value = loc.epsg;
    if (scaleIn && loc.scale) scaleIn.value = loc.scale;
    if (rotIn) rotIn.value = loc.rotation || 0;
  }

  _readLocationFormIntoState() {
    const latVal = parseFloat(document.getElementById("anchorLatInput")?.value);
    const lonVal = parseFloat(document.getElementById("anchorLonInput")?.value);
    const modeVal = document.getElementById("crsModeSelect")?.value || "auto";
    const epsgRaw = document.getElementById("crsEpsgInput")?.value;
    const scaleRaw = document.getElementById("coordScaleInput")?.value;
    const rotRaw = parseFloat(document.getElementById("coordRotationInput")?.value);
    if (!Number.isNaN(latVal)) this.state.selectedLocation.lat = latVal;
    if (!Number.isNaN(lonVal)) this.state.selectedLocation.lon = lonVal;
    this.state.selectedLocation.coord_mode = modeVal;
    this.state.selectedLocation.epsg = epsgRaw ? parseInt(epsgRaw, 10) : null;
    this.state.selectedLocation.scale = scaleRaw ? parseFloat(scaleRaw) : null;
    this.state.selectedLocation.rotation = Number.isNaN(rotRaw) ? 0 : rotRaw;
    this._syncLocationInputsFromState();
  }

  _appendLocationToFormData(formData) {
    this._readLocationFormIntoState();
    const loc = this.state.selectedLocation;
    formData.append("location_name", loc.location_name);
    formData.append("anchor_lat", String(loc.lat));
    formData.append("anchor_lon", String(loc.lon));
    formData.append("coord_mode", loc.coord_mode || "auto");
    if (loc.epsg) formData.append("epsg", String(loc.epsg));
    if (loc.scale) formData.append("scale", String(loc.scale));
    formData.append("rotation", String(loc.rotation || 0));
  }

  bindNetworkEvents() {
    this._syncLocationInputsFromState();

    const presetSel = document.getElementById("geoPresetSelect");
    if (presetSel) {
      presetSel.addEventListener("change", () => {
        const [coordsPart, labelPart] = (presetSel.value || "").split("|");
        if (coordsPart && labelPart) {
          const [latS, lonS] = coordsPart.split(",");
          this.state.selectedLocation.lat = parseFloat(latS);
          this.state.selectedLocation.lon = parseFloat(lonS);
          this.state.selectedLocation.location_name = labelPart;
          this._syncLocationInputsFromState();
        }
      });
    }

    const searchBtn = document.getElementById("geoLocationSearchBtn");
    const searchInput = document.getElementById("geoLocationSearchInput");
    const resultsBox = document.getElementById("geoLocationResults");
    const runGeoSearch = async () => {
      const q = (searchInput?.value || "").trim();
      if (!q) return;
      if (searchBtn) searchBtn.disabled = true;
      try {
        const res = await fetch(`${this.apiBase}/api/geo/search?q=${encodeURIComponent(q)}&limit=6`);
        const data = await res.json();
        const items = data.results || [];
        if (resultsBox) {
          if (!items.length) {
            resultsBox.innerHTML = '<div class="small text-muted" style="padding:6px;">No matching localities found.</div>';
          } else {
            resultsBox.innerHTML = items.map((it, idx) =>
              `<button type="button" class="geo-search-item" data-idx="${idx}">
                <strong>${this.escapeHtml(it.short_name || it.location_name)}</strong>
                <div class="text-muted" style="font-size:10.5px;">${this.escapeHtml(it.display_name || it.location_name)} (${Number(it.lat).toFixed(4)}, ${Number(it.lon).toFixed(4)})</div>
              </button>`
            ).join("");
            resultsBox.querySelectorAll(".geo-search-item").forEach((btn) => {
              btn.addEventListener("click", () => {
                const picked = items[parseInt(btn.getAttribute("data-idx"), 10)];
                if (picked) {
                  this.state.selectedLocation.location_name = picked.location_name || picked.display_name;
                  this.state.selectedLocation.lat = Number(picked.lat);
                  this.state.selectedLocation.lon = Number(picked.lon);
                  this._syncLocationInputsFromState();
                  resultsBox.style.display = "none";
                  this.showToast(`Selected location: ${picked.short_name || picked.location_name}`, "info");
                }
              });
            });
          }
          resultsBox.style.display = "block";
        }
      } catch (err) {
        this.showToast(`Location search unavailable: ${err.message}`, "warning");
      } finally {
        if (searchBtn) searchBtn.disabled = false;
      }
    };
    if (searchBtn) searchBtn.addEventListener("click", runGeoSearch);
    if (searchInput) {
      searchInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          runGeoSearch();
        }
      });
    }

    const confirmLocBtn = document.getElementById("confirmApplyLocationBtn");
    if (confirmLocBtn) {
      confirmLocBtn.addEventListener("click", async () => {
        this._readLocationFormIntoState();
        if (!this.state.activeNetwork) {
          this.showToast(`Location confirmed: ${this.state.selectedLocation.location_name}`, "success");
          return;
        }
        confirmLocBtn.disabled = true;
        try {
          const loc = this.state.selectedLocation;
          const res = await fetch(`${this.apiBase}/api/network/location`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              location_name: loc.location_name,
              anchor_lat: loc.lat,
              anchor_lon: loc.lon,
              coord_mode: loc.coord_mode || "auto",
              epsg: loc.epsg || null,
              scale: loc.scale || null,
              rotation: loc.rotation || 0,
            }),
          });
          if (!res.ok) throw new Error("Failed updating network location");
          this.state.realGeoFeatures = null;
          this.state.realGeoBboxKey = null;
          this.state.leafletNetworkKey = {};
          await this.loadActiveNetwork();
          this.showToast(`Map anchored to ${loc.location_name}!`, "success");
        } catch (err) {
          this.showToast(`Location update error: ${err.message}`, "error");
        } finally {
          confirmLocBtn.disabled = false;
        }
      });
    }

    const form = document.getElementById("networkUploadForm");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fileInput = document.getElementById("networkFileInput");
        if (!fileInput.files.length) return;

        const formData = new FormData();
        formData.append("file", fileInput.files[0]);
        this._appendLocationToFormData(formData);

        const uploadBtn = document.getElementById("uploadNetworkBtn");
        uploadBtn.disabled = true;
        uploadBtn.textContent = "Parsing EPANET & Loading Map...";

        try {
          const res = await fetch(`${this.apiBase}/api/network/upload`, {
            method: "POST",
            body: formData,
          });

          if (!res.ok) {
            const err = await res.json();
            throw new Error(err.detail || "Upload failed");
          }

          const network = await res.json();
          this.state.activeNetwork = network;
          this.state.realGeoFeatures = null;
          this.state.realGeoBboxKey = null;
          this.showToast(`Network "${network.name}" overlaid onto real map!`, "success");
          await this.loadActiveNetwork();
        } catch (err) {
          this.showToast(`Network load error: ${err.message}`, "error");
        } finally {
          uploadBtn.disabled = false;
          uploadBtn.textContent = "Load Network onto Real Map";
        }
      });
    }

    const loadVijBtn = document.getElementById("loadVijayanagarDemoBtn");
    if (loadVijBtn) {
      loadVijBtn.addEventListener("click", async () => {
        try {
          // Ensure Vijayanagar, Mysuru anchor is selected for the Vijayanagar demo if user hasn't picked a custom anchor
          const presetSel = document.getElementById("geoPresetSelect");
          if (presetSel && presetSel.selectedIndex === 0) {
            this.state.selectedLocation.location_name = "Vijayanagar, Mysuru, Karnataka, India";
            this.state.selectedLocation.lat = 12.333285;
            this.state.selectedLocation.lon = 76.612560;
            this._syncLocationInputsFromState();
          }
          const resp = await fetch("mysuru_vijayanagar_demo.inp");
          const blob = await resp.blob();
          const formData = new FormData();
          formData.append("file", blob, "mysuru_vijayanagar_demo.inp");
          this._appendLocationToFormData(formData);
          const res = await fetch(`${this.apiBase}/api/network/upload`, { method: "POST", body: formData });
          const network = await res.json();
          this.state.activeNetwork = network;
          this.state.realGeoFeatures = null;
          this.state.realGeoBboxKey = null;
          this.showToast('Loaded "mysuru_vijayanagar_demo.inp" over Vijayanagar, Mysuru!', "success");
          await this.loadActiveNetwork();
        } catch (err) {
          this.showToast(`Error loading Vijayanagar demo: ${err.message}`, "error");
        }
      });
    }

    const loadDemoNetBtn = document.getElementById("loadDemoNetworkBtn");
    if (loadDemoNetBtn) {
      loadDemoNetBtn.addEventListener("click", async () => {
        try {
          const resp = await fetch("sample_network.inp");
          const blob = await resp.blob();
          const formData = new FormData();
          formData.append("file", blob, "sample_network.inp");
          this._appendLocationToFormData(formData);
          const res = await fetch(`${this.apiBase}/api/network/upload`, { method: "POST", body: formData });
          const network = await res.json();
          this.state.activeNetwork = network;
          this.state.realGeoFeatures = null;
          this.state.realGeoBboxKey = null;
          this.showToast('Loaded demo network "sample_network.inp"!', "success");
          await this.loadActiveNetwork();
        } catch (err) {
          this.showToast(`Error loading demo network: ${err.message}`, "error");
        }
      });
    }

    const loadNet3Btn = document.getElementById("loadNet3ValvesBtn");
    if (loadNet3Btn) {
      loadNet3Btn.addEventListener("click", async () => {
        try {
          const resp = await fetch("Net3_valves.inp");
          const blob = await resp.blob();
          const formData = new FormData();
          formData.append("file", blob, "Net3_valves.inp");
          this._appendLocationToFormData(formData);
          const res = await fetch(`${this.apiBase}/api/network/upload`, { method: "POST", body: formData });
          const network = await res.json();
          this.state.activeNetwork = network;
          this.state.realGeoFeatures = null;
          this.state.realGeoBboxKey = null;
          this.showToast('Loaded EPANET Benchmark "Net3_valves.inp"!', "success");
          await this.loadActiveNetwork();
        } catch (err) {
          this.showToast(`Error loading Net3: ${err.message}`, "error");
        }
      });
    }

    const validateBtn = document.getElementById("validateNetworkBtn");
    if (validateBtn) {
      validateBtn.addEventListener("click", async () => {
        try {
          const res = await fetch(`${this.apiBase}/api/network/validate`, { method: "POST" });
          const val = await res.json();
          if (val.is_valid) {
            let msg = `Network is valid! Junctions: ${val.elements.junctions}, Pipes: ${val.elements.pipes}.`;
            if (val.warnings.length) msg += ` Warnings: ${val.warnings.join(" ")}`;
            this.showToast(msg, "success");
          } else {
            this.showToast(`Validation issues: ${val.errors.join("; ")}`, "warning");
          }
        } catch (err) {
          this.showToast("Validation check failed.", "error");
        }
      });
    }

    const baselineBtn = document.getElementById("generateBaselineBtn");
    if (baselineBtn) {
      baselineBtn.addEventListener("click", async () => {
        baselineBtn.disabled = true;
        baselineBtn.textContent = "Simulating Baseline...";
        try {
          const res = await fetch(`${this.apiBase}/api/baseline/run`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ duration_hours: 24, timestep_seconds: 3600 }),
          });
          if (!res.ok) throw new Error("Baseline simulation failed");
          const b = await res.json();
          this.showToast(`Hydraulic Baseline "${b.name}" generated & stored!`, "success");
          await this.loadBaseline();
        } catch (err) {
          this.showToast(`Baseline error: ${err.message}`, "error");
        } finally {
          baselineBtn.disabled = false;
          baselineBtn.textContent = "Run Baseline Simulation";
        }
      });
    }
  }

  async loadActiveNetwork() {
    try {
      const res = await fetch(`${this.apiBase}/api/network`);
      if (res.ok) {
        const network = await res.json();
        if (network) {
          this.state.activeNetwork = network;
          this.state.activeScenarioId = null;
          this.state.activeScenarioPipe = null;
          this.state.selectedMapNodeId = null;
          this.state.selectedMapPipeId = null;
          this.state.selectedElement = null;
          this.state.mapZoom = 1;
          this.state.mapPan = { x: 0, y: 0 };
          this.state.decisionNodeComparisons = [];
          this.state.decisionStrategies = [];
          this.state.activeDecisionStratIdx = 2;
          this.state.leafletNetworkKey = {};
          this.state.realGeoFeatures = null;
          this.state.realGeoBboxKey = null;
          const insp = document.getElementById("mapNodeInspector");
          if (insp) insp.style.display = "none";
          this.updateNetworkSummaryUI(network);
          await this.loadFacilities();
          await this.loadNetworkElements();
          await this.loadBaseline();

          // Reset Burst & Detection UI state for the newly loaded network
          const targetBadge = document.getElementById("decisionTargetPipe");
          if (targetBadge) targetBadge.textContent = "None Selected";

          const decBody = document.getElementById("decisionNodeComparisonBody");
          if (decBody) {
            decBody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">Click "⚡ Compare 3 Strategies" above to evaluate every node and connected building.</td></tr>';
          }
          const decStrip = document.getElementById("decisionNodeSummaryStrip");
          if (decStrip) {
            decStrip.innerHTML = '<span class="badge badge-neutral">Click "⚡ Compare 3 Strategies" above to evaluate every node and connected building.</span>';
          }
          const decBanner = document.getElementById("decisionFeasibilityBanner");
          if (decBanner) decBanner.style.display = "none";
          const decHighlights = document.getElementById("decisionHighlightsList");
          if (decHighlights) decHighlights.innerHTML = '<li class="text-muted">Click "⚡ Compare 3 Strategies" above to run live hydraulic optimisation across the active network.</li>';
          const decFacBody = document.getElementById("decisionFacilityImpactBody");
          if (decFacBody) decFacBody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">Run strategy comparison to inspect per-facility pressures &amp; violation hours.</td></tr>';
          const gemBody = document.getElementById("geminiValidationBody");
          if (gemBody) gemBody.innerHTML = '<p class="text-muted small">Click "⚡ Compare 3 Strategies" to run deterministic optimisation followed by optional Gemini secondary review.</p>';
          const gemBadge = document.getElementById("geminiConsistencyBadge");
          if (gemBadge) {
            gemBadge.textContent = "Not Run";
            gemBadge.className = "badge badge-neutral";
          }
          ["stratCardDoNothing", "stratCardNearest", "stratCardOptimised"].forEach((id) => {
            document.getElementById(id)?.classList.remove("recommended");
          });

          const banner = document.getElementById("detectionAlertBanner");
          if (banner) banner.style.display = "none";

          const candTable = document.getElementById("candidatesTableBody");
          if (candTable) candTable.innerHTML = '<tr><td colspan="5" class="text-center text-muted">Select a pipe and run localisation to evaluate candidates.</td></tr>';

          const expCard = document.getElementById("localisationExplanationCard");
          if (expCard) expCard.style.display = "none";

          const ovDet = document.getElementById("ovLatestDetection");
          if (ovDet) ovDet.textContent = "Normal";
          const ovDetTime = document.getElementById("ovLatestDetectionTime");
          if (ovDetTime) ovDetTime.textContent = "--";

          // Refresh live readings to match the new network
          await this.fetchReadings();
        }
      }
    } catch (e) {
      console.warn("Could not retrieve active network:", e);
    }
  }

  async loadBaseline() {
    try {
      const res = await fetch(`${this.apiBase}/api/baseline`);
      const statusBadge = document.getElementById("baselineStatusBadge");
      const emptyNotice = document.getElementById("baselineEmptyNotice");
      const metricsRow = document.getElementById("baselineMetricsRow");
      const chartContainer = document.getElementById("baselineChartContainer");

      if (!res.ok) return;
      const baseline = await res.json();

      if (!baseline) {
        if (statusBadge) {
          statusBadge.textContent = "Baseline: Not Generated";
          statusBadge.className = "badge badge-neutral";
        }
        if (emptyNotice) emptyNotice.style.display = "block";
        if (metricsRow) metricsRow.style.display = "none";
        if (chartContainer) chartContainer.style.display = "none";
        return;
      }

      const isStale = baseline.status === "stale_version_mismatch";
      if (statusBadge) {
        statusBadge.textContent = isStale ? `Baseline Stale (Model v${baseline.network_version})` : `Active Baseline: ${baseline.name}`;
        statusBadge.className = isStale ? "badge badge-warning" : "badge badge-success";
      }

      if (emptyNotice) emptyNotice.style.display = "none";
      if (metricsRow) metricsRow.style.display = "grid";
      if (chartContainer) chartContainer.style.display = "block";

      const s = baseline.summary || {};
      document.getElementById("baseAvgPressure").textContent = `${s.avg_pressure || "--"} m`;
      document.getElementById("baseTotalDelivered").textContent = `${s.total_delivered_m3 || "--"} m³`;
      document.getElementById("basePeakDemand").textContent = `Peak: ${s.peak_demand_lps || "--"} L/s`;
      document.getElementById("baseDuration").textContent = `${baseline.duration_hours} hrs`;
      document.getElementById("baseTimestep").textContent = `Timestep: ${baseline.timestep_seconds}s`;
      document.getElementById("baseModelVersion").textContent = `v${baseline.network_version}`;
      document.getElementById("baseVersionMatch").textContent = isStale ? "⚠️ Model Changed: Re-run Required" : "Version Synchronized";
      document.getElementById("baseVersionMatch").className = isStale ? "metric-sub text-red" : "metric-sub text-green";

      // Fetch time-series and render baseline curve
      const sRes = await fetch(`${this.apiBase}/api/baseline/series`);
      if (sRes.ok) {
        const seriesData = await sRes.json();
        this.renderBaselineChart(seriesData);
      }
    } catch (e) {
      console.warn("Failed to load baseline:", e);
    }
  }

  renderBaselineChart(seriesData) {
    const canvas = document.getElementById("baselineChart");
    if (!canvas) return;

    if (this.state.baselineChart) {
      this.state.baselineChart.destroy();
      this.state.baselineChart = null;
    }

    const labels = (seriesData.time_hours || []).map(h => `${h}:00`);

    const jKeys = Object.keys(seriesData.junctions || {});
    const j1Key = jKeys[0] || "J1";
    const j1Series = jKeys.length ? seriesData.junctions[j1Key].series : [35, 34, 32, 30, 33, 36];
    const demandSeries = seriesData.demand?.time_series_lps || [120, 115, 180, 210, 175, 140, 125];

    this.state.baselineChart = new Chart(canvas, {
      type: "line",
      data: {
        labels: labels.length ? labels : ["00:00", "04:00", "08:00", "12:00", "16:00", "20:00", "24:00"],
        datasets: [
          {
            label: `Nominal Head Node ${j1Key} (m)`,
            data: j1Series,
            borderColor: "#0284c7",
            backgroundColor: "rgba(2, 132, 199, 0.08)",
            yAxisID: "yPressure",
            tension: 0.35,
            fill: true,
          },
          {
            label: "Total Delivered Demand (L/s)",
            data: demandSeries,
            borderColor: "#10b981",
            backgroundColor: "rgba(16, 185, 129, 0.08)",
            yAxisID: "yDemand",
            tension: 0.35,
            borderDash: [5, 5],
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { position: "top" },
          tooltip: { mode: "index", intersect: false },
        },
        scales: {
          yPressure: {
            type: "linear",
            position: "left",
            title: { display: true, text: "Pressure Head (m)" },
          },
          yDemand: {
            type: "linear",
            position: "right",
            title: { display: true, text: "Demand (L/s)" },
            grid: { drawOnChartArea: false },
          },
        },
      },
    });
  }

  updateNetworkSummaryUI(net) {
    const pill = document.getElementById("currentNetworkName");
    const summaryBox = document.getElementById("networkSummaryContent");
    const ovStatus = document.getElementById("ovNetworkStatus");
    const ovDetails = document.getElementById("ovNetworkDetails");

    const loc = net.location || {};
    if (loc.location_name) {
      this.state.selectedLocation.location_name = loc.location_name;
      if (loc.anchor_lat) this.state.selectedLocation.lat = loc.anchor_lat;
      if (loc.anchor_lon) this.state.selectedLocation.lon = loc.anchor_lon;
      if (loc.coord_mode) this.state.selectedLocation.coord_mode = loc.coord_mode;
      this._syncLocationInputsFromState();
    }

    if (pill) pill.textContent = `${net.name} (v${net.version})`;
    if (ovStatus) ovStatus.textContent = "Online (Active)";
    if (ovDetails) ovDetails.textContent = `${net.elements.junctions} Nodes, ${net.elements.pipes} Pipes`;

    if (summaryBox) {
      summaryBox.innerHTML = `
        <div class="stat-line"><span>Model:</span><strong>${this.escapeHtml(net.filename)}</strong></div>
        <div class="stat-line"><span>Location:</span><strong>${this.escapeHtml((loc.location_name || "Vijayanagar, Mysuru").split(",")[0])}</strong></div>
        <div class="stat-line"><span>Coord Class:</span><strong>${this.escapeHtml(loc.coord_classification || (net.has_coordinates ? "local_schematic" : "missing"))}</strong></div>
        <div class="stat-line"><span>Junctions:</span><strong>${net.elements.junctions}</strong></div>
        <div class="stat-line"><span>Pipes:</span><strong>${net.elements.pipes}</strong></div>
        <div class="stat-line"><span>Reservoirs / Tanks:</span><strong>${net.elements.reservoirs} / ${net.elements.tanks}</strong></div>
        <div class="stat-line"><span>Pumps / Valves:</span><strong>${net.elements.pumps} / ${net.elements.valves}</strong></div>
      `;
    }
  }

  async loadNetworkElements() {
    try {
      const res = await fetch(`${this.apiBase}/api/network/elements`);
      if (res.ok) {
        const elements = await res.json();
        this.state.networkElements = elements;
        this.populatePipeSelect(elements.pipes);
        this.populateFacilityJunctionSelect(elements.junctions);
        this.updateWorkflowBadges(elements.hydraulic_state || {});
        this.renderNetworkSchematic(elements, "networkMap");
        if (document.getElementById("burstLiveMap")) {
          this.renderNetworkSchematic(elements, "burstLiveMap");
        }
        if (document.getElementById("decisionStrategyMap")) {
          const strat = (this.state.decisionStrategies || [])[this.state.activeDecisionStratIdx] || null;
          this.renderNetworkSchematic(elements, "decisionStrategyMap", strat);
        }
        if (document.getElementById("complaintsGisMap")) {
          this.renderNetworkSchematic(elements, "complaintsGisMap");
        }
        this.renderNodeAllocationsDirectory(elements);
        // Fetch real-world OSM roads, building footprints & mapped facilities asynchronously
        this.fetchRealGeoFeatures(elements);
      }
    } catch (e) {
      console.warn("Failed to load detailed elements:", e);
    }
  }

  async fetchRealGeoFeatures(elements, force = false) {
    const elems = elements || this.state.networkElements;
    if (!elems || !elems.bounds) return;
    const b = elems.bounds;
    if (b.south === undefined || b.west === undefined) return;
    const bKey = `${Number(b.south).toFixed(4)},${Number(b.west).toFixed(4)},${Number(b.north).toFixed(4)},${Number(b.east).toFixed(4)}`;
    if (!force && this.state.realGeoBboxKey === bKey && this.state.realGeoFeatures) {
      return;
    }

    const statusStrip = document.getElementById("mapGeoStatusStrip");
    if (statusStrip) {
      statusStrip.style.display = "flex";
      statusStrip.innerHTML = '<span>⏳ Fetching real OpenStreetMap roads, building footprints &amp; public facilities...</span><span class="text-muted">© OpenStreetMap contributors</span>';
    }

    try {
      const pad = 0.0025;
      const url = `${this.apiBase}/api/geo/features?south=${b.south - pad}&west=${b.west - pad}&north=${b.north + pad}&east=${b.east + pad}`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const geoData = await res.json();
      this.state.realGeoFeatures = geoData;
      this.state.realGeoBboxKey = bKey;

      if (statusStrip) {
        const c = geoData.counts || {};
        if (geoData.provider_status === "ok") {
          statusStrip.innerHTML = `
            <span>🌍 <strong>Real OSM Data:</strong> ${c.building_footprints || 0} mapped building footprints &bull; ${c.roads || 0} roads &bull; ${c.facilities || 0} real facilities ${geoData.cached ? "(Cached)" : "(Live Overpass)"}</span>
            <span class="text-muted">© OpenStreetMap contributors</span>
          `;
        } else {
          statusStrip.innerHTML = `
            <span>⚠️ ${this.escapeHtml(geoData.warning || "Overpass GIS features temporarily unavailable; OpenStreetMap street tiles active.")}</span>
            <span class="text-muted">© OpenStreetMap contributors</span>
          `;
        }
      }

      // Re-render real geo overlays onto active Leaflet maps without forcing zoom reset
      this.renderRealGeoLayer(this.state.networkElements, "networkMap");
      if (document.getElementById("burstLiveMap")) {
        this.renderRealGeoLayer(this.state.networkElements, "burstLiveMap");
      }
      if (document.getElementById("decisionStrategyMap")) {
        this.renderRealGeoLayer(this.state.networkElements, "decisionStrategyMap");
      }
    } catch (err) {
      if (statusStrip) {
        statusStrip.style.display = "flex";
        statusStrip.innerHTML = `<span>⚠️ Real GIS Overpass lookup unavailable (${this.escapeHtml(err.message)}). Base map &amp; hydraulic simulation remain active.</span>`;
      }
    }
  }

  updateWorkflowBadges(hState) {
    const phase = hState.phase || "normal";
    const mapBadge = document.getElementById("mapWorkflowStateBadge");
    const burstBadge = document.getElementById("burstMapStatusBadge");

    let text = "State: Normal Baseline";
    let cls = "badge badge-success";
    if (phase === "burst") {
      text = `Burst Active: Pipe ${hState.injected_burst_pipe || "--"}`;
      cls = "badge badge-critical";
    } else if (phase === "localised") {
      const top = (hState.localisation_candidates && hState.localisation_candidates[0]) ? hState.localisation_candidates[0].pipe_id : "--";
      text = `Burst: ${hState.injected_burst_pipe || "--"} · Top Suspect: ${top}`;
      cls = "badge badge-warning";
    } else if (phase === "repaired") {
      const pct = hState.recovery ? hState.recovery.pressure_recovery_pct : 100;
      text = `Post-Repair Restored (${pct}%)`;
      cls = "badge badge-success";
    }
    if (mapBadge) {
      mapBadge.textContent = text;
      mapBadge.className = cls;
    }
    if (burstBadge) {
      burstBadge.textContent = text;
      burstBadge.className = cls;
    }
  }

  bindMapControls() {
    document.querySelectorAll(".map-filter-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll(".map-filter-btn").forEach((b) => b.classList.remove("active"));
        btn.classList.add("active");
        this.state.mapFilterType = btn.getAttribute("data-btype") || "All";
        if (this.state.networkElements) {
          this.renderRealGeoLayer(this.state.networkElements, "networkMap");
          this.renderNetworkSchematic(this.state.networkElements, "networkMap");
        }
      });
    });

    const layerMap = {
      layerRoadsBuildings: "roadsBuildings",
      layerPipesJunctions: "pipesJunctions",
      layerNodeIds: "nodeIds",
      layerPipeIds: "pipeIds",
      layerValvesPumpsSensors: "valvesPumpsSensors",
      layerCriticalFacilities: "criticalFacilities",
      layerAffectedAreas: "affectedAreas",
      layerSimulatedAllocations: "simulatedAllocations",
    };

    Object.keys(layerMap).forEach((elId) => {
      const cb = document.getElementById(elId);
      if (cb) {
        cb.addEventListener("change", () => {
          this.state.mapLayers[layerMap[elId]] = cb.checked;
          if (cb.parentElement) {
            cb.parentElement.classList.toggle("active", cb.checked);
          }
          if (this.state.networkElements) {
            this.renderRealGeoLayer(this.state.networkElements, "networkMap");
            this.renderNetworkSchematic(this.state.networkElements, "networkMap");
          }
        });
      }
    });

    const baseLayerSelect = document.getElementById("mapBaseLayerSelect");
    if (baseLayerSelect) {
      baseLayerSelect.addEventListener("change", async () => {
        const val = baseLayerSelect.value || "osm";
        if (val === "google_sat") {
          let apiKey = this.state.googleMapsApiKey;
          if (!apiKey) {
            apiKey = window.prompt("Enter your authorised Google Maps Platform API Key (Map Tiles API):") || "";
            if (!apiKey.trim()) {
              baseLayerSelect.value = this.state.baseLayerKey || "osm";
              this.showToast("Google Satellite requires an authorised Google Maps API key.", "warning");
              return;
            }
            this.state.googleMapsApiKey = apiKey.trim();
            localStorage.setItem("aquapilot_gmaps_key", this.state.googleMapsApiKey);
          }
          const ok = await this._initGoogleSatelliteSession(this.state.googleMapsApiKey);
          if (!ok) {
            baseLayerSelect.value = this.state.baseLayerKey || "osm";
            return;
          }
        }
        this.state.baseLayerKey = val;
        this._applyBaseLayerToAllMaps();
      });
    }

    const zoomIn = document.getElementById("mapZoomInBtn");
    const zoomOut = document.getElementById("mapZoomOutBtn");
    const fitBtn = document.getElementById("mapFitBtn");
    const zoomReset = document.getElementById("mapResetZoomBtn");
    if (zoomIn) zoomIn.addEventListener("click", () => this.adjustMapZoom(1));
    if (zoomOut) zoomOut.addEventListener("click", () => this.adjustMapZoom(-1));
    if (fitBtn) fitBtn.addEventListener("click", () => {
      const map = this.state.leafletMaps && this.state.leafletMaps["networkMap"];
      const bnd = this.state.leafletBounds && this.state.leafletBounds["networkMap"];
      if (map && bnd) {
        map.fitBounds(bnd, { padding: [36, 36] });
      }
    });
    if (zoomReset) zoomReset.addEventListener("click", () => {
      this.state.selectedMapNodeId = null;
      this.state.selectedMapPipeId = null;
      this.state.selectedElement = null;
      this.state.mapFilterType = "All";
      document.querySelectorAll(".map-filter-btn").forEach((b) => {
        b.classList.toggle("active", b.getAttribute("data-btype") === "All");
      });
      const insp = document.getElementById("mapNodeInspector");
      if (insp) insp.style.display = "none";
      if (this.state.networkElements) {
        this.renderNetworkSchematic(this.state.networkElements, "networkMap", null, true);
      }
    });

    const searchInput = document.getElementById("nodeAllocSearchInput");
    const typeFilter = document.getElementById("nodeAllocTypeFilter");
    if (searchInput) {
      searchInput.addEventListener("input", () => {
        if (this.state.networkElements) this.renderNodeAllocationsDirectory(this.state.networkElements);
      });
    }
    if (typeFilter) {
      typeFilter.addEventListener("change", () => {
        if (this.state.networkElements) this.renderNodeAllocationsDirectory(this.state.networkElements);
      });
    }
  }

  adjustMapZoom(delta) {
    const map = this.state.leafletMaps && this.state.leafletMaps["networkMap"];
    if (map) {
      if (delta > 0) map.zoomIn();
      else map.zoomOut();
    }
  }

  applySvgTransform() {
    // Handled natively by Leaflet pan/zoom
  }

  getBuildingMeta(bType) {
    const meta = {
      "Hospital": { icon: "🏥", color: "#dc2626", bg: "#fee2e2", chipClass: "type-hospital", short: "Hosp", isCritical: true },
      "Clinic": { icon: "🩺", color: "#e11d48", bg: "#ffe4e6", chipClass: "type-clinic", short: "Clinic", isCritical: true },
      "Fire Station": { icon: "🚒", color: "#ea580c", bg: "#ffedd5", chipClass: "type-fire", short: "Fire", isCritical: true },
      "Police Station": { icon: "🚓", color: "#4f46e5", bg: "#e0e7ff", chipClass: "type-police", short: "Police", isCritical: true },
      "School": { icon: "🏫", color: "#ca8a04", bg: "#fef9c3", chipClass: "type-school", short: "School", isCritical: false },
      "College": { icon: "🎓", color: "#b45309", bg: "#fef3c7", chipClass: "type-school", short: "College", isCritical: false },
      "Government Building": { icon: "🏛️", color: "#475569", bg: "#f1f5f9", chipClass: "type-gov", short: "Gov", isCritical: false },
      "Water Treatment Plant": { icon: "💧", color: "#059669", bg: "#d1fae5", chipClass: "type-storage", short: "WTP", isCritical: true },
      "Water Storage": { icon: "💧", color: "#0284c7", bg: "#e0f2fe", chipClass: "type-storage", short: "Water", isCritical: true },
      "Storage House": { icon: "🏭", color: "#7c3aed", bg: "#f3e8ff", chipClass: "type-storage", short: "Storage", isCritical: false },
      "Shop": { icon: "🏪", color: "#0d9488", bg: "#ccfbf1", chipClass: "type-shop", short: "Shop", isCritical: false },
      "Public Facility": { icon: "🏢", color: "#475569", bg: "#f1f5f9", chipClass: "type-gov", short: "Public", isCritical: false },
      "House": { icon: "🏠", color: "#0284c7", bg: "#e0f2fe", chipClass: "type-house", short: "House", isCritical: false },
    };
    return meta[bType] || meta["House"];
  }

  selectMapNode(nodeId) {
    this.state.selectedMapNodeId = nodeId;
    this.state.selectedMapPipeId = null;
    if (this.state.networkElements) {
      this.renderNetworkSchematic(this.state.networkElements, "networkMap");
      this.showNodeInspector(nodeId);
    }
  }

  selectMapPipe(pipeId) {
    this.state.selectedMapPipeId = pipeId;
    this.state.selectedMapNodeId = null;
    if (this.state.networkElements) {
      this.renderNetworkSchematic(this.state.networkElements, "networkMap");
      this.showPipeInspector(pipeId);
    }
  }

  selectMapBuilding(buildingId) {
    const elems = this.state.networkElements;
    if (!elems) return;
    const b = (elems.buildings || []).find((x) => x.id === buildingId);
    if (!b) return;
    this.state.selectedMapNodeId = b.connected_node;
    this.state.selectedMapPipeId = null;
    this.renderNetworkSchematic(elems, "networkMap");
    this.showBuildingInspector(b);
  }

  focusMapNode(nodeId) {
    this.state.selectedMapNodeId = nodeId;
    this.state.selectedMapPipeId = null;
    if (this.state.networkElements) {
      this.renderNetworkSchematic(this.state.networkElements, "networkMap");
      this.showNodeInspector(nodeId);
      const map = this.state.leafletMaps && this.state.leafletMaps["networkMap"];
      const coordLookup = this.state.leafletNodeCoords && this.state.leafletNodeCoords["networkMap"];
      if (map && coordLookup && coordLookup[nodeId]) {
        const targetZoom = Math.max(map.getZoom(), 16);
        map.setView(coordLookup[nodeId], targetZoom, { animate: true });
      }
      const mapEl = document.getElementById("networkMap");
      if (mapEl) mapEl.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }

  showNodeInspector(nodeId) {
    const insp = document.getElementById("mapNodeInspector");
    const elems = this.state.networkElements;
    if (!insp || !elems) return;
    const node = (elems.junctions || []).find((j) => j.id === nodeId);
    if (!node) {
      insp.style.display = "none";
      return;
    }
    const allocs = (elems.node_allocations && elems.node_allocations[nodeId]) || [];
    const verifiedAllocs = allocs.filter((b) => b.connection_kind === "confirmed" && !b.is_synthetic);
    const simulatedAllocs = allocs.filter((b) => b.connection_kind !== "confirmed" || b.is_synthetic);
    const bp = node.baseline_pressure ?? node.nominal_pressure ?? "--";
    const cp = node.current_pressure ?? bp;
    const diff = typeof node.pressure_diff === "number" ? node.pressure_diff : 0;
    const pipeLinksHtml = (node.connected_pipes || []).map((pid) =>
      `<button type="button" class="btn btn-sm btn-outline" style="padding:1px 6px; font-size:11px;" onclick="app.selectMapPipe('${this.escapeHtml(pid)}')">Pipe ${this.escapeHtml(pid)}</button>`
    ).join(" ");

    const renderList = (list, labelOverride = null) => list.map((b) => {
      const m = this.getBuildingMeta(b.building_type);
      const connLabel = labelOverride || (b.connection_kind === "confirmed" ? "✅ Verified Hydraulic Link" : "📐 Simulated Hydraulic Allocation");
      return `
        <div class="inspector-item" style="border-left-color:${m.color};">
          <div><strong>${m.icon} ${this.escapeHtml(b.name)}</strong></div>
          <div style="color:#475569; font-size:11px;">
            ${this.escapeHtml(b.building_type)} · Min Req: ${b.required_pressure}m · <span>${connLabel}</span>
          </div>
        </div>
      `;
    }).join("");

    insp.innerHTML = `
      <h4>
        <span>🔵 Junction Node ${this.escapeHtml(node.id)}</span>
        <button type="button" class="inspector-close" onclick="document.getElementById('mapNodeInspector').style.display='none';">&times;</button>
      </h4>
      <div class="inspector-kv-grid">
        <div><span class="text-muted">Elevation:</span><br><strong>${node.elevation} m</strong></div>
        <div><span class="text-muted">Base Demand:</span><br><strong>${node.base_demand}</strong></div>
        <div><span class="text-muted">Baseline P:</span><br><strong>${bp} m</strong></div>
        <div><span class="text-muted">Current P:</span><br><strong style="color:${node.is_abnormal ? '#dc2626' : '#059669'}">${cp} m (${diff > 0 ? '-' + diff : '+' + Math.abs(diff)}m)</strong></div>
        <div><span class="text-muted">Lat / Lon:</span><br><strong>${Number(node.lat ?? node.y).toFixed(5)}, ${Number(node.lon ?? node.x).toFixed(5)}</strong></div>
        <div><span class="text-muted">Raw (X, Y):</span><br><strong>${node.raw_x ?? "--"}, ${node.raw_y ?? "--"}</strong></div>
      </div>
      <div style="margin-bottom:8px;">
        <span class="text-muted" style="display:block; margin-bottom:3px;">Connected Pipes:</span>
        <div style="display:flex; flex-wrap:wrap; gap:4px;">${pipeLinksHtml || '<span class="text-muted">None</span>'}</div>
      </div>
      <div style="font-weight:600; color:#1e293b; margin-bottom:4px;">Verified Service Connections (${verifiedAllocs.length}):</div>
      ${verifiedAllocs.length ? renderList(verifiedAllocs, "✅ Verified Connection") : '<div class="text-muted small mb-2">No verified municipal service-connection records for this junction.</div>'}
      <div style="font-weight:600; color:#475569; margin-bottom:4px;">Simulated / Unverified Node Assignments (${simulatedAllocs.length}):</div>
      ${simulatedAllocs.length ? renderList(simulatedAllocs, "📐 Simulated / Unverified") : '<div class="text-muted small">None.</div>'}
    `;
    insp.style.display = "block";
  }

  showPipeInspector(pipeId) {
    const insp = document.getElementById("mapNodeInspector");
    const elems = this.state.networkElements;
    if (!insp || !elems) return;
    const pipe = (elems.pipes || []).find((p) => p.id === pipeId);
    if (!pipe) return;

    const hState = elems.hydraulic_state || {};
    const candMatch = (hState.localisation_candidates || []).find((c) => c.pipe_id === pipe.id);
    let statusBadge = '<span class="badge badge-info">Normal</span>';
    if (pipe.status_label === "burst") statusBadge = '<span class="badge badge-critical">Burst (Injected Scenario)</span>';
    else if (pipe.status_label === "suspected" || candMatch) statusBadge = `<span class="badge badge-warning">Suspected Rank #${candMatch ? candMatch.rank : '?'}</span>`;
    else if (pipe.status_label === "repaired") statusBadge = '<span class="badge badge-success">Repaired &amp; Restored</span>';

    const vertCount = (pipe.vertices || []).length;
    insp.innerHTML = `
      <h4>
        <span>📏 Pipe ${this.escapeHtml(pipe.id)}</span>
        <button type="button" class="inspector-close" onclick="document.getElementById('mapNodeInspector').style.display='none';">&times;</button>
      </h4>
      <div style="margin-bottom:8px;">
        Status: ${statusBadge}
        ${elems.is_synthetic_network ? '<span class="badge badge-warning" style="margin-left:4px;">Simulated Pipe</span>' : ""}
      </div>
      <div class="inspector-kv-grid">
        <div><span class="text-muted">Start Node:</span><br><a href="#" onclick="app.selectMapNode('${this.escapeHtml(pipe.start_node)}');return false;"><strong>${this.escapeHtml(pipe.start_node)}</strong></a></div>
        <div><span class="text-muted">End Node:</span><br><a href="#" onclick="app.selectMapNode('${this.escapeHtml(pipe.end_node)}');return false;"><strong>${this.escapeHtml(pipe.end_node)}</strong></a></div>
        <div><span class="text-muted">Length:</span><br><strong>${pipe.length} m</strong></div>
        <div><span class="text-muted">Diameter:</span><br><strong>${pipe.diameter_mm || (pipe.diameter * 1000).toFixed(0)} mm</strong></div>
        <div><span class="text-muted">Material:</span><br><strong>${this.escapeHtml(pipe.material || 'EPANET Conduit')}</strong></div>
        <div><span class="text-muted">Roughness:</span><br><strong>C = ${pipe.roughness}</strong></div>
        <div><span class="text-muted">Baseline Flow:</span><br><strong>${pipe.baseline_flow_lps ?? 0} L/s</strong></div>
        <div><span class="text-muted">Current Flow:</span><br><strong>${pipe.current_flow_lps ?? 0} L/s</strong></div>
        <div><span class="text-muted">Pipe Class:</span><br><strong>${this.escapeHtml(pipe.pipe_class || 'distribution')}</strong></div>
        <div><span class="text-muted">[VERTICES]:</span><br><strong>${vertCount} intermediate pt(s)</strong></div>
      </div>
      ${candMatch ? `<div class="inspector-item" style="border-left-color:#ea580c;"><strong>Localisation Match #${candMatch.rank}</strong><br>RMSE: ${candMatch.matching_error} m · Confidence: ${candMatch.confidence_score}%</div>` : ""}
    `;
    insp.style.display = "block";
  }

  showRealOsmFacilityInspector(fac, matchedInfo = null) {
    const insp = document.getElementById("mapNodeInspector");
    const elems = this.state.networkElements;
    if (!insp) return;
    const m = this.getBuildingMeta(fac.category);
    const matchedFac = matchedInfo && matchedInfo.matched ? matchedInfo.hydraulic_facility : null;
    let supplyHtml = '<span class="badge badge-neutral">Service Connection: Unverified (Proximity ≠ Pipe Link)</span>';
    let supplyBody = '<div class="text-muted small">No verified municipal service connection exists between this real OpenStreetMap building and the uploaded pipeline model.</div>';

    if (matchedFac && elems) {
      const node = (elems.junctions || []).find((j) => j.id === matchedFac.connected_junction);
      const cp = node ? (node.current_pressure ?? node.nominal_pressure ?? "--") : "--";
      const ok = typeof cp === "number" && cp >= matchedFac.required_pressure;
      supplyHtml = `<span class="badge ${ok ? 'badge-success' : 'badge-critical'}">Matched Node ${this.escapeHtml(matchedFac.connected_junction)} (${cp}m)</span>`;
      supplyBody = `<div class="inspector-item"><strong>Simulated Hydraulic Status:</strong> ${ok ? "Normal / Compliant" : "Affected / Below Minimum Pressure"} (Min ${matchedFac.required_pressure}m)</div>`;
    }

    const tagsRows = Object.entries(fac.tags || {}).slice(0, 6).map(([k, v]) =>
      `<span class="badge badge-neutral" style="margin:2px;">${this.escapeHtml(k)}: ${this.escapeHtml(v)}</span>`
    ).join("");

    insp.innerHTML = `
      <h4>
        <span>${m.icon} ${this.escapeHtml(fac.name)}</span>
        <button type="button" class="inspector-close" onclick="document.getElementById('mapNodeInspector').style.display='none';">&times;</button>
      </h4>
      <div style="margin-bottom:8px;">
        <span class="badge badge-success">Real OpenStreetMap Feature</span>
        <div class="mt-1">${supplyHtml}</div>
      </div>
      <div class="inspector-kv-grid">
        <div><span class="text-muted">Category:</span><br><strong>${this.escapeHtml(fac.category)}</strong></div>
        <div><span class="text-muted">OSM ID:</span><br><strong>${this.escapeHtml(fac.osm_type)}/${this.escapeHtml(fac.osm_id)}</strong></div>
        <div><span class="text-muted">Latitude:</span><br><strong>${Number(fac.lat).toFixed(6)}</strong></div>
        <div><span class="text-muted">Longitude:</span><br><strong>${Number(fac.lon).toFixed(6)}</strong></div>
      </div>
      ${fac.address ? `<div class="small mb-2"><strong>Address:</strong> ${this.escapeHtml(fac.address)}</div>` : ""}
      ${supplyBody}
      <div class="mt-2">${tagsRows}</div>
    `;
    insp.style.display = "block";
  }

  showBuildingInspector(b) {
    const insp = document.getElementById("mapNodeInspector");
    const elems = this.state.networkElements;
    if (!insp || !elems) return;
    const node = (elems.junctions || []).find((j) => j.id === b.connected_node);
    const m = this.getBuildingMeta(b.building_type);
    const cp = node ? (node.current_pressure ?? node.nominal_pressure ?? 30) : 30;
    const ok = cp >= b.required_pressure;
    const connBadge = b.connection_kind === "confirmed"
      ? '<span class="badge badge-success">Confirmed Hydraulic Connection</span>'
      : '<span class="badge badge-neutral">Estimated Service-Area Association</span>';

    insp.innerHTML = `
      <h4>
        <span>${m.icon} ${this.escapeHtml(b.name)}</span>
        <button type="button" class="inspector-close" onclick="document.getElementById('mapNodeInspector').style.display='none';">&times;</button>
      </h4>
      <div style="margin-bottom:8px;">${connBadge}</div>
      <div class="inspector-kv-grid">
        <div><span class="text-muted">Category:</span><br><strong>${this.escapeHtml(b.building_type)}</strong></div>
        <div><span class="text-muted">Supply Node:</span><br><a href="#" onclick="app.selectMapNode('${this.escapeHtml(b.connected_node)}');return false;"><strong>Node ${this.escapeHtml(b.connected_node)}</strong></a></div>
        <div><span class="text-muted">Required P:</span><br><strong>${b.required_pressure} m</strong></div>
        <div><span class="text-muted">Current P:</span><br><strong style="color:${ok ? '#059669' : '#dc2626'}">${cp} m (${ok ? 'Protected' : 'Reduced'})</strong></div>
      </div>
      <div class="text-muted small">
        ${b.is_synthetic ? "Note: Building footprint & placement are simulated for visual neighborhood context." : "Registered facility connected to hydraulic node."}
      </div>
    `;
    insp.style.display = "block";
  }

  renderNodeAllocationsDirectory(elements) {
    const tbody = document.getElementById("nodeAllocationsTableBody");
    const strip = document.getElementById("allocSummaryStrip");
    if (!tbody || !elements) return;

    const junctions = elements.junctions || [];
    const buildings = elements.buildings || [];
    const allocMap = elements.node_allocations || {};

    if (strip) {
      const countOf = (t) => buildings.filter((b) => b.building_type === t).length;
      strip.innerHTML = `
        <span class="badge badge-info">🔵 ${junctions.length} Nodes</span>
        <span class="building-chip type-hospital">🏥 ${countOf("Hospital")} Hospitals</span>
        <span class="building-chip type-fire">🚒 ${countOf("Fire Station")} Fire Stations</span>
        <span class="building-chip type-police">🚓 ${countOf("Police Station")} Police Stations</span>
        <span class="building-chip type-storage">🏭 ${countOf("Storage House")} Storage Houses</span>
        <span class="building-chip type-shop">🏪 ${countOf("Shop")} Shops</span>
        <span class="building-chip type-house">🏠 ${countOf("House")} Houses</span>
        <span class="badge badge-success">🔗 ${buildings.length} Active Node Connections</span>
      `;
    }

    const q = (document.getElementById("nodeAllocSearchInput")?.value || "").trim().toLowerCase();
    const tFilter = document.getElementById("nodeAllocTypeFilter")?.value || "All";

    const filtered = junctions.filter((j) => {
      const connected = allocMap[j.id] || [];
      if (tFilter !== "All" && !connected.some((b) => b.building_type === tFilter)) {
        return false;
      }
      if (!q) return true;
      if (String(j.id).toLowerCase().includes(q)) return true;
      return connected.some((b) =>
        b.name.toLowerCase().includes(q) || b.building_type.toLowerCase().includes(q)
      );
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">No matching node-to-building connections found.</td></tr>';
      return;
    }

    tbody.innerHTML = filtered.map((j) => {
      const connected = allocMap[j.id] || [];
      const civic = connected.filter((b) => b.building_type !== "House");
      const houses = connected.filter((b) => b.building_type === "House");

      const civicHtml = civic.length
        ? civic.map((b) => {
            const m = this.getBuildingMeta(b.building_type);
            return `<span class="building-chip ${m.chipClass}">${m.icon} ${this.escapeHtml(b.name)}</span>`;
          }).join("")
        : '<span class="text-muted small">—</span>';

      const housesHtml = houses.length
        ? houses.map((b) => `<span class="building-chip type-house">🏠 ${this.escapeHtml(b.name)}</span>`).join("")
        : '<span class="text-muted small">—</span>';

      return `
        <tr>
          <td>
            <strong>Node ${this.escapeHtml(j.id)}</strong>
            <div class="text-muted small">Elev: ${j.elevation}m</div>
          </td>
          <td><strong>${j.nominal_pressure ?? "--"} m</strong></td>
          <td>${civicHtml}</td>
          <td>${housesHtml}</td>
          <td><span class="badge badge-info">${connected.length} linked</span></td>
          <td>
            <button type="button" class="btn btn-sm btn-outline" onclick="app.focusMapNode('${this.escapeHtml(j.id)}')">🔍 Focus</button>
          </td>
        </tr>
      `;
    }).join("");
  }

  populatePipeSelect(pipes) {
    const burstSel = document.getElementById("burstPipeSelect");
    const decSel = document.getElementById("decisionPipeSelect");
    const prevBurstVal = (burstSel && burstSel.value) || this.state.activeScenarioPipe || "";
    const prevDecVal = (decSel && decSel.value) || this.state.activeScenarioPipe || "";

    const fill = (selectEl, prevVal = "", defaultFirst = true) => {
      if (!selectEl) return;
      selectEl.innerHTML = '<option value="">Select a target pipe...</option>';
      if (Array.isArray(pipes)) {
        pipes.forEach((p) => {
          const opt = document.createElement("option");
          opt.value = p.id;
          opt.textContent = `Pipe ${p.id} (${p.start_node} → ${p.end_node}, D=${p.diameter_mm || p.diameter}mm)`;
          selectEl.appendChild(opt);
        });
        const hasPrev = prevVal && Array.from(selectEl.options).some((o) => o.value === prevVal);
        if (hasPrev) {
          selectEl.value = prevVal;
        } else if (defaultFirst && pipes.length > 0) {
          selectEl.selectedIndex = 1;
        }
      }
    };
    fill(burstSel, prevBurstVal, true);
    fill(decSel, prevDecVal, true);
  }

  createNeighbourhoodCanvasLayer(elements, nodeLatLngMap, worldBounds, isGeo) {
    const appRef = this;
    const NeighbourhoodLayer = L.Layer.extend({
      onAdd(map) {
        this._map = map;
        this._canvas = L.DomUtil.create("canvas", "leaflet-neighbourhood-canvas");
        this._canvas.style.position = "absolute";
        this._canvas.style.pointerEvents = "none";
        this._canvas.style.zIndex = "150";
        const pane = map.getPane("tilePane") || map.getPane("overlayPane");
        pane.appendChild(this._canvas);
        map.on("move zoom viewreset resize", this._reset, this);
        this._reset();
      },
      onRemove(map) {
        map.off("move zoom viewreset resize", this._reset, this);
        if (this._canvas && this._canvas.parentNode) {
          this._canvas.parentNode.removeChild(this._canvas);
        }
      },
      _reset() {
        const map = this._map;
        const size = map.getSize();
        if (!size.x || !size.y) return;
        const topLeft = map.containerPointToLayerPoint([0, 0]);
        L.DomUtil.setPosition(this._canvas, topLeft);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        this._canvas.width = size.x * dpr;
        this._canvas.height = size.y * dpr;
        this._canvas.style.width = `${size.x}px`;
        this._canvas.style.height = `${size.y}px`;
        const ctx = this._canvas.getContext("2d");
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        this._draw(ctx, size);
      },
      _draw(ctx, size) {
        const map = this._map;
        // 1. Light municipal GIS terrain background
        ctx.fillStyle = "#eef2f6";
        ctx.fillRect(0, 0, size.x, size.y);

        if (!appRef.state.mapLayers.roadsBuildings) return;

        const minX = worldBounds.minX;
        const maxX = worldBounds.maxX;
        const minY = worldBounds.minY;
        const maxY = worldBounds.maxY;
        const spanX = Math.max(1e-5, maxX - minX);
        const spanY = Math.max(1e-5, maxY - minY);

        const toPx = (wx, wy) => map.latLngToContainerPoint(L.latLng(wy, wx));
        const pOrigin = toPx(minX, minY);
        const pCorner = toPx(maxX, maxY);
        const pxPerWorld = Math.max(0.2, Math.abs(pCorner.x - pOrigin.x) / spanX);

        const viewB = map.getBounds();
        const vMinX = Math.min(minX - spanX * 0.4, viewB.getWest());
        const vMaxX = Math.max(maxX + spanX * 0.4, viewB.getEast());
        const vMinY = Math.min(minY - spanY * 0.4, viewB.getSouth());
        const vMaxY = Math.max(maxY + spanY * 0.4, viewB.getNorth());

        const colsTarget = 7;
        const rowsTarget = 5;
        const stepX = spanX / colsTarget;
        const stepY = spanY / rowsTarget;
        const startCol = Math.floor((vMinX - minX) / stepX) - 1;
        const endCol = Math.ceil((vMaxX - minX) / stepX) + 1;
        const startRow = Math.floor((vMinY - minY) / stepY) - 1;
        const endRow = Math.ceil((vMaxY - minY) / stepY) + 1;

        // 2. City Blocks, Green Parks & Architectural Building Footprints
        const maxBlocks = 220;
        let drawnBlocks = 0;
        for (let r = startRow; r < endRow && drawnBlocks < maxBlocks; r++) {
          for (let c = startCol; c < endCol && drawnBlocks < maxBlocks; c++) {
            drawnBlocks++;
            const wx0 = minX + c * stepX;
            const wy0 = minY + r * stepY;
            const wx1 = wx0 + stepX;
            const wy1 = wy0 + stepY;
            const tl = toPx(wx0, wy1);
            const br = toPx(wx1, wy0);
            const bw = br.x - tl.x;
            const bh = br.y - tl.y;
            if (br.x < -80 || tl.x > size.x + 80 || br.y < -80 || tl.y > size.y + 80) continue;
            if (bw < 18 || bh < 18) continue;

            const pad = Math.min(8, bw * 0.1, bh * 0.1);
            const bx = tl.x + pad;
            const by = tl.y + pad;
            const ibw = bw - 2 * pad;
            const ibh = bh - 2 * pad;
            const hash = Math.abs((r * 73856093) ^ (c * 19349663));
            const isPark = hash % 6 === 1;

            ctx.fillStyle = isPark ? "#d4edd8" : "#e3e8ee";
            ctx.strokeStyle = isPark ? "#86efac" : "#cbd5e1";
            ctx.lineWidth = 1;
            ctx.beginPath();
            if (ctx.roundRect) {
              ctx.roundRect(bx, by, ibw, ibh, 5);
            } else {
              ctx.rect(bx, by, ibw, ibh);
            }
            ctx.fill();
            ctx.stroke();

            if (isPark) {
              ctx.strokeStyle = "#fef3c7";
              ctx.lineWidth = 2.5;
              ctx.beginPath();
              ctx.moveTo(bx + 6, by + ibh - 6);
              ctx.quadraticCurveTo(bx + ibw * 0.5, by + ibh * 0.4, bx + ibw - 6, by + 6);
              ctx.stroke();
              const nTrees = Math.min(8, Math.max(3, Math.floor((ibw * ibh) / 1400)));
              for (let t = 0; t < nTrees; t++) {
                const tx = bx + 10 + (((hash + t * 41) % 79) / 100) * Math.max(10, ibw - 20);
                const ty = by + 10 + (((hash + t * 29) % 79) / 100) * Math.max(10, ibh - 20);
                ctx.fillStyle = "rgba(34, 197, 94, 0.35)";
                ctx.beginPath();
                ctx.arc(tx, ty, 6, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = "rgba(22, 163, 74, 0.55)";
                ctx.beginPath();
                ctx.arc(tx - 1.5, ty - 1.5, 3.2, 0, Math.PI * 2);
                ctx.fill();
              }
            } else {
              if (ibh > 46) {
                ctx.strokeStyle = "#f8fafc";
                ctx.lineWidth = Math.max(3, Math.min(7, ibh * 0.1));
                ctx.beginPath();
                ctx.moveTo(bx + 3, by + ibh / 2);
                ctx.lineTo(bx + ibw - 3, by + ibh / 2);
                ctx.stroke();
              }
              if (ibw > 70) {
                ctx.strokeStyle = "#f8fafc";
                ctx.lineWidth = Math.max(3, Math.min(6, ibw * 0.08));
                ctx.beginPath();
                ctx.moveTo(bx + ibw / 2, by + 3);
                ctx.lineTo(bx + ibw / 2, by + ibh - 3);
                ctx.stroke();
              }

              if (ibw > 34 && ibh > 30) {
                const subCols = Math.min(5, Math.max(2, Math.floor(ibw / 26)));
                const subRows = Math.min(4, Math.max(2, Math.floor(bh / 24)));
                for (let sr = 0; sr < subRows; sr++) {
                  for (let sc = 0; sc < subCols; sc++) {
                    if ((hash + sr * 7 + sc * 13) % 4 === 0) continue;
                    const cellW = (ibw - 10) / subCols;
                    const cellH = (ibh - 10) / subRows;
                    const fx = bx + 5 + sc * cellW + cellW * 0.14;
                    const fy = by + 5 + sr * cellH + cellH * 0.14;
                    const fw = Math.max(6, cellW * 0.72);
                    const fh = Math.max(5, cellH * 0.68);
                    ctx.fillStyle = "rgba(100, 116, 139, 0.22)";
                    ctx.fillRect(fx + 1.5, fy + 1.5, fw, fh);
                    const isComm = (hash + sr + sc) % 5 === 0;
                    ctx.fillStyle = isComm ? "#d5dfe8" : "#eae3d9";
                    ctx.strokeStyle = isComm ? "#94a3b8" : "#c4b9a8";
                    ctx.lineWidth = 0.8;
                    ctx.fillRect(fx, fy, fw, fh);
                    ctx.strokeRect(fx, fy, fw, fh);
                    if (!isComm && fw > 10) {
                      ctx.strokeStyle = "rgba(148, 138, 122, 0.45)";
                      ctx.beginPath();
                      ctx.moveTo(fx + 2, fy + fh / 2);
                      ctx.lineTo(fx + fw - 2, fy + fh / 2);
                      ctx.stroke();
                    }
                  }
                }
              }
            }
          }
        }

        // 3. River / Canal near Reservoirs or Tanks
        const waterSrc = (elements.reservoirs && elements.reservoirs[0]) || (elements.tanks && elements.tanks[0]);
        if (waterSrc && nodeLatLngMap[waterSrc.id]) {
          const rPx = map.latLngToContainerPoint(nodeLatLngMap[waterSrc.id]);
          ctx.save();
          ctx.strokeStyle = "#93c5fd";
          ctx.lineWidth = Math.max(14, Math.min(34, pxPerWorld * 2.5));
          ctx.lineCap = "round";
          ctx.globalAlpha = 0.6;
          ctx.beginPath();
          ctx.moveTo(-40, rPx.y - 36);
          ctx.quadraticCurveTo(rPx.x, rPx.y + 18, rPx.x + 220, rPx.y - 45);
          ctx.lineTo(size.x + 60, rPx.y - 25);
          ctx.stroke();
          ctx.restore();
        }

        // 4. Paved Street Corridors Aligned Directly Under Water Pipelines
        const maxRoadPipes = Math.min(elements.pipes.length, 650);
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.strokeStyle = "#cbd5e1";
        ctx.lineWidth = 14;
        ctx.beginPath();
        for (let i = 0; i < maxRoadPipes; i++) {
          const p = elements.pipes[i];
          const ll1 = nodeLatLngMap[p.start_node];
          const ll2 = nodeLatLngMap[p.end_node];
          if (!ll1 || !ll2) continue;
          const pt1 = map.latLngToContainerPoint(ll1);
          const pt2 = map.latLngToContainerPoint(ll2);
          ctx.moveTo(pt1.x, pt1.y);
          ctx.lineTo(pt2.x, pt2.y);
        }
        ctx.stroke();

        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 10.5;
        ctx.beginPath();
        for (let i = 0; i < maxRoadPipes; i++) {
          const p = elements.pipes[i];
          const ll1 = nodeLatLngMap[p.start_node];
          const ll2 = nodeLatLngMap[p.end_node];
          if (!ll1 || !ll2) continue;
          const pt1 = map.latLngToContainerPoint(ll1);
          const pt2 = map.latLngToContainerPoint(ll2);
          ctx.moveTo(pt1.x, pt1.y);
          ctx.lineTo(pt2.x, pt2.y);
        }
        ctx.stroke();

        // 5. Arterial Avenues & Neighbourhood Grid Roads
        const vNames = ["1st Ave", "Waterworks Way", "Central Blvd", "Civic Center Rd", "Hospital Ave", "Oakridge St", "Market St", "Park Ln"];
        const hNames = ["North Ring Rd", "Main Arterial St", "School Rd", "Commerce Ave", "Elm St", "South Pkwy"];
        const colPxWidth = Math.abs(toPx(minX + stepX, minY).x - pOrigin.x);
        const rowPxHeight = Math.abs(toPx(minX, minY + stepY).y - pOrigin.y);

        for (let c = startCol; c <= endCol; c++) {
          const wx = minX + c * stepX;
          const p1 = toPx(wx, vMinY);
          const p2 = toPx(wx, vMaxY);
          if (p1.x < -30 || p1.x > size.x + 30) continue;
          const isArt = Math.abs(c) % 2 === 1;
          ctx.strokeStyle = "#cbd5e1";
          ctx.lineWidth = isArt ? 15 : 10;
          ctx.beginPath(); ctx.moveTo(p1.x, 0); ctx.lineTo(p2.x, size.y); ctx.stroke();

          ctx.strokeStyle = isArt ? "#ffffff" : "#f8fafc";
          ctx.lineWidth = isArt ? 12 : 7.5;
          ctx.beginPath(); ctx.moveTo(p1.x, 0); ctx.lineTo(p2.x, size.y); ctx.stroke();

          if (isArt) {
            ctx.save();
            ctx.setLineDash([7, 7]);
            ctx.strokeStyle = "rgba(245, 158, 11, 0.55)";
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(p1.x, 0); ctx.lineTo(p2.x, size.y); ctx.stroke();
            ctx.restore();

            if (colPxWidth > 42 && p1.x > 24 && p1.x < size.x - 24) {
              const vLabel = vNames[Math.abs(c) % vNames.length];
              ctx.save();
              ctx.translate(p1.x + 3.5, Math.min(size.y - 60, Math.max(110, size.y * 0.56)));
              ctx.rotate(-Math.PI / 2);
              ctx.font = "600 9.5px Inter, system-ui, sans-serif";
              ctx.fillStyle = "rgba(71, 85, 105, 0.85)";
              ctx.fillText(vLabel, 0, 0);
              ctx.restore();
            }
          }
        }

        for (let r = startRow; r <= endRow; r++) {
          const wy = minY + r * stepY;
          const p1 = toPx(vMinX, wy);
          const p2 = toPx(vMaxX, wy);
          if (p1.y < -30 || p1.y > size.y + 30) continue;
          const isArt = Math.abs(r) % 2 === 1;
          ctx.strokeStyle = "#cbd5e1";
          ctx.lineWidth = isArt ? 15 : 10;
          ctx.beginPath(); ctx.moveTo(0, p1.y); ctx.lineTo(size.x, p2.y); ctx.stroke();

          ctx.strokeStyle = isArt ? "#ffffff" : "#f8fafc";
          ctx.lineWidth = isArt ? 12 : 7.5;
          ctx.beginPath(); ctx.moveTo(0, p1.y); ctx.lineTo(size.x, p2.y); ctx.stroke();

          if (isArt) {
            ctx.save();
            ctx.setLineDash([7, 7]);
            ctx.strokeStyle = "rgba(245, 158, 11, 0.55)";
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(0, p1.y); ctx.lineTo(size.x, p2.y); ctx.stroke();
            ctx.restore();

            if (rowPxHeight > 36 && p1.y > 42 && p1.y < size.y - 46) {
              ctx.font = "600 9.5px Inter, system-ui, sans-serif";
              ctx.fillStyle = "rgba(71, 85, 105, 0.88)";
              ctx.fillText(hNames[Math.abs(r) % hNames.length], 14, p1.y - 4);
            }
          }
        }
      },
    });
    return new NeighbourhoodLayer();
  }

  async _initGoogleSatelliteSession(apiKey) {
    try {
      const resp = await fetch(`https://tile.googleapis.com/v1/createSession?key=${encodeURIComponent(apiKey)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mapType: "satellite", language: "en-US", region: "IN" }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (!data.session) throw new Error("No Map Tiles session returned");
      this.state.googleTileTemplate = `https://tile.googleapis.com/v1/2dtiles/{z}/{x}/{y}?session=${encodeURIComponent(data.session)}&key=${encodeURIComponent(apiKey)}`;
      this.showToast("Authorised Google Satellite tile session active.", "success");
      return true;
    } catch (err) {
      this.showToast(`Google Satellite session unavailable (${err.message}). Keeping OpenStreetMap.`, "warning");
      return false;
    }
  }

  _createBaseTileLayer(providerKey, fallbackCanvas, map, isMainMap) {
    let url = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
    let attribution = "&copy; OpenStreetMap contributors";
    let maxZoom = 19;

    if (providerKey === "carto") {
      url = "https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png";
      attribution = "&copy; OpenStreetMap contributors &copy; CARTO";
    } else if (providerKey === "satellite") {
      url = "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
      attribution = "&copy; Esri, Maxar, Earthstar Geographics";
    } else if (providerKey === "google_sat" && this.state.googleTileTemplate) {
      url = this.state.googleTileTemplate;
      attribution = "Imagery &copy; Google Maps Platform";
      maxZoom = 20;
    }

    const tileLayer = L.tileLayer(url, { attribution, maxZoom });
    let errCount = 0;
    tileLayer.on("tileerror", () => {
      errCount++;
      if (errCount === 3 && fallbackCanvas && !map.hasLayer(fallbackCanvas)) {
        fallbackCanvas.addTo(map);
        if (isMainMap) {
          const statusStrip = document.getElementById("mapGeoStatusStrip");
          if (statusStrip) {
            statusStrip.style.display = "flex";
            statusStrip.innerHTML = "<span>⚠️ Map tiles temporarily unavailable (offline/blocked). Displaying network coordinates fallback; hydraulic simulations remain fully active.</span>";
          }
        }
      }
    });
    return tileLayer;
  }

  _applyBaseLayerToAllMaps() {
    const providerKey = this.state.baseLayerKey || "osm";
    Object.keys(this.state.leafletMaps || {}).forEach((cid) => {
      const map = this.state.leafletMaps[cid];
      if (!map) return;
      const oldBase = this.state.leafletBaseLayers && this.state.leafletBaseLayers[cid];
      if (oldBase && map.hasLayer(oldBase)) {
        map.removeLayer(oldBase);
      }
      const nextBase = this._createBaseTileLayer(providerKey, null, map, cid === "networkMap");
      nextBase.addTo(map);
      if (nextBase.bringToBack) nextBase.bringToBack();
      if (!this.state.leafletBaseLayers) this.state.leafletBaseLayers = {};
      this.state.leafletBaseLayers[cid] = nextBase;
    });
  }

  renderRealGeoLayer(elements, targetContainerId = "networkMap") {
    const map = this.state.leafletMaps && this.state.leafletMaps[targetContainerId];
    const geoGroup = this.state.leafletGeoGroups && this.state.leafletGeoGroups[targetContainerId];
    const geoData = this.state.realGeoFeatures;
    if (!map || !geoGroup) return;

    geoGroup.clearLayers();
    if (!geoData || geoData.provider_status !== "ok") return;

    const isMainMap = targetContainerId === "networkMap";
    const layers = this.state.mapLayers || {};
    const filterType = isMainMap ? (this.state.mapFilterType || "All") : "All";
    const matchByOsmId = {};
    (geoData.matched_hydraulic_facilities || []).forEach((m) => {
      if (m.matched && m.osm_facility && m.osm_facility.id) {
        matchByOsmId[m.osm_facility.id] = m;
      }
    });

    const canvasRenderer = L.canvas({ padding: 0.35 });

    // 1. Real OpenStreetMap mapped roads & building footprints
    if (layers.roadsBuildings !== false) {
      (geoData.building_footprints || []).forEach((bf) => {
        if (!Array.isArray(bf.coords) || bf.coords.length < 3) return;
        const poly = L.polygon(bf.coords, {
          renderer: canvasRenderer,
          color: "#94a3b8",
          weight: 0.9,
          fillColor: "#cbd5e1",
          fillOpacity: 0.38,
        });
        if (bf.name) {
          poly.bindTooltip(`🏢 ${bf.name} (${bf.building_kind || "building"})`);
        }
        poly.addTo(geoGroup);
      });

      (geoData.roads || []).forEach((rd) => {
        if (!Array.isArray(rd.coords) || rd.coords.length < 2) return;
        const line = L.polyline(rd.coords, {
          renderer: canvasRenderer,
          color: "#64748b",
          weight: rd.highway === "primary" || rd.highway === "secondary" ? 2.0 : 1.0,
          opacity: 0.28,
        });
        if (rd.name) {
          line.bindTooltip(`🛣️ ${rd.name} (${rd.highway})`, { sticky: true });
        }
        line.addTo(geoGroup);
      });
    }

    // 2. Real OpenStreetMap mapped facilities (exact GPS coords, NO fabricated hydraulic connections)
    if (layers.criticalFacilities !== false) {
      (geoData.facilities || []).forEach((fac) => {
        if (filterType !== "All") {
          if (filterType === "Hospital" && fac.category !== "Hospital" && fac.category !== "Clinic") return;
          else if (filterType !== "Hospital" && fac.category !== filterType) return;
        }
        const m = this.getBuildingMeta(fac.category);
        const matchedInfo = matchByOsmId[fac.id] || null;
        const matchedRing = matchedInfo ? "border-color:#059669; box-shadow:0 0 0 2px rgba(16,185,129,0.4);" : `border-color:${m.color};`;
        const pinHtml = `<div class="osm-facility-pin" style="${matchedRing}" title="${this.escapeHtml(fac.name)}">${m.icon}</div>`;

        L.marker([fac.lat, fac.lon], {
          icon: L.divIcon({
            className: "",
            html: pinHtml,
            iconSize: [22, 22],
            iconAnchor: [11, 11],
          }),
        })
          .bindTooltip(`${m.icon} <strong>${this.escapeHtml(fac.name)}</strong><br><span style="font-size:10px;">${this.escapeHtml(fac.category)} · Real OSM (${Number(fac.lat).toFixed(4)}, ${Number(fac.lon).toFixed(4)})</span>`)
          .on("click", () => {
            if (isMainMap) this.showRealOsmFacilityInspector(fac, matchedInfo);
          })
          .addTo(geoGroup);
      });
    }
  }

  renderNetworkSchematic(elements, targetContainerId = "networkMap", strategyOverlay = null, forceFit = false) {
    const container = document.getElementById(targetContainerId);
    const isMainMap = targetContainerId === "networkMap";
    const placeholder = isMainMap ? document.getElementById("mapPlaceholder") : null;
    const badge = isMainMap ? document.getElementById("mapModeBadge") : null;
    const integrityBanner = isMainMap ? document.getElementById("mapIntegrityBanner") : null;
    if (!container || !window.L) return;
    if (placeholder) placeholder.style.display = "none";

    const nodes = (elements.junctions || []).concat(elements.reservoirs || [], elements.tanks || []);
    if (!nodes.length) return;

    const locMeta = elements.location || {};
    const isGeoNative = Boolean(elements.is_geo);
    const isSyntheticNet = Boolean(elements.is_synthetic_network ?? !isGeoNative);

    if (badge) {
      badge.textContent = isGeoNative
        ? `Real Map + ${locMeta.crs_label || "WGS84"}`
        : `Real OSM Map + Anchored Local .inp`;
      badge.className = isGeoNative ? "badge badge-success" : "badge badge-info";
    }

    if (integrityBanner) {
      integrityBanner.style.display = "flex";
      integrityBanner.className = isSyntheticNet ? "map-integrity-banner" : "map-integrity-banner verified";
      const anchorStr = `${this.escapeHtml(locMeta.location_name || "Vijayanagar, Mysuru")} (${Number(locMeta.anchor_lat || 12.3333).toFixed(4)}°N, ${Number(locMeta.anchor_lon || 76.6126).toFixed(4)}°E · Scale ${locMeta.scale_m_per_unit || 1} m/unit)`;
      integrityBanner.innerHTML = isSyntheticNet
        ? `<span>⚠️ SIMULATED PIPELINE NETWORK — NOT VERIFIED MUNICIPAL INFRASTRUCTURE</span><span style="font-weight:500;">${this.escapeHtml(locMeta.crs_label || "Local X-Y")} &bull; Anchor: ${anchorStr}</span>`
        : `<span>✅ GEOGRAPHICALLY REFERENCED NETWORK (${this.escapeHtml(locMeta.crs_label || "WGS84")})</span><span style="font-weight:500;">${this.escapeHtml(locMeta.location_name || "")}</span>`;
    }

    const layers = this.state.mapLayers || {
      roadsBuildings: true,
      pipesJunctions: true,
      nodeIds: true,
      pipeIds: true,
      valvesPumpsSensors: true,
      criticalFacilities: true,
      affectedAreas: true,
      simulatedAllocations: false,
    };

    const hState = elements.hydraulic_state || {};
    const buildings = elements.buildings || [];
    const filterType = isMainMap ? (this.state.mapFilterType || "All") : "All";
    const selectedNode = isMainMap ? this.state.selectedMapNodeId : null;
    const selectedPipe = isMainMap ? this.state.selectedMapPipeId : null;

    const pImpact = strategyOverlay ? (strategyOverlay.pressure_impact || {}) : {};
    const overlayPressures = strategyOverlay ? (pImpact.node_pressures || {}) : null;
    const closedValvesSet = new Set((strategyOverlay && strategyOverlay.valves_closed) || []);
    const isolatedPipesSet = new Set(pImpact.isolated_pipes || []);
    const isolatedNodesSet = new Set(pImpact.isolated_nodes || []);
    const affectedNodesSet = new Set(
      strategyOverlay ? (pImpact.affected_nodes || []) : (hState.abnormal_nodes || [])
    );
    const burstPipeId = strategyOverlay ? pImpact.burst_pipe : hState.injected_burst_pipe;
    const candMap = {};
    if (!strategyOverlay && Array.isArray(hState.localisation_candidates)) {
      hState.localisation_candidates.forEach((c) => { candMap[c.pipe_id] = c; });
    }

    // All nodes now carry real WGS84 lat/lon (native WGS84/UTM or explicitly anchored)
    const nodeLatLngMap = {};
    nodes.forEach((n) => {
      const lat = n.lat !== undefined ? n.lat : n.y;
      const lon = n.lon !== undefined ? n.lon : n.x;
      nodeLatLngMap[n.id] = L.latLng(Number(lat), Number(lon));
    });

    if (!this.state.leafletNodeCoords) this.state.leafletNodeCoords = {};
    this.state.leafletNodeCoords[targetContainerId] = nodeLatLngMap;

    const netKey = `${this.state.activeNetwork ? this.state.activeNetwork.id : 'x'}_${nodes.length}_${locMeta.anchor_lat || 0}_${locMeta.anchor_lon || 0}_${locMeta.scale_m_per_unit || 1}`;
    const existingMap = this.state.leafletMaps[targetContainerId];
    const isSameNetwork = existingMap && this.state.leafletNetworkKey[targetContainerId] === netKey;

    let map = existingMap;
    if (!isSameNetwork) {
      if (existingMap) {
        existingMap.remove();
      }
      container.innerHTML = "";
      map = L.map(container, {
        crs: L.CRS.EPSG3857,
        preferCanvas: true,
        zoomControl: false,
        minZoom: 3,
        maxZoom: 20,
        zoomSnap: 0.25,
        attributionControl: true,
      });
      this.state.leafletMaps[targetContainerId] = map;
      this.state.leafletNetworkKey[targetContainerId] = netKey;
      if (isMainMap) this.state.leafletMap = map;

      const worldBounds = elements.bounds || { minX: 76.60, maxX: 76.62, minY: 12.32, maxY: 12.34 };
      const fallbackCanvas = this.createNeighbourhoodCanvasLayer(elements, nodeLatLngMap, worldBounds, true);
      const baseTileLayer = this._createBaseTileLayer(this.state.baseLayerKey || "osm", fallbackCanvas, map, isMainMap);
      baseTileLayer.addTo(map);
      if (!this.state.leafletBaseLayers) this.state.leafletBaseLayers = {};
      this.state.leafletBaseLayers[targetContainerId] = baseTileLayer;

      if (!this.state.leafletGeoGroups) this.state.leafletGeoGroups = {};
      this.state.leafletGeoGroups[targetContainerId] = L.layerGroup().addTo(map);
      this.state.leafletOverlayGroups[targetContainerId] = L.layerGroup().addTo(map);

      if (isSyntheticNet) {
        const WatermarkCtrl = L.Control.extend({
          options: { position: "bottomleft" },
          onAdd() {
            const div = L.DomUtil.create("div", "gis-watermark-pill");
            div.innerHTML = "Real Map: <strong>OpenStreetMap</strong> | Overlay: <strong>Simulated .inp</strong> (Not Municipal GIS)";
            return div;
          },
        });
        new WatermarkCtrl().addTo(map);
      }

      if (this.state.realGeoFeatures) {
        this.renderRealGeoLayer(elements, targetContainerId);
      }
    } else {
      map.invalidateSize();
    }

    const overlayGroup = this.state.leafletOverlayGroups[targetContainerId];
    overlayGroup.clearLayers();

    const canvasRenderer = L.canvas({ padding: 0.5 });
    const isDense = elements.junctions.length > 25;
    const isVeryDense = elements.junctions.length > 200;

    // 1. Affected & Isolated Areas Layer (radius in meters on L.CRS.EPSG3857)
    if (layers.affectedAreas) {
      const zoneRadiusM = isVeryDense ? 18 : (isDense ? 35 : 55);
      elements.junctions.forEach((j) => {
        const ll = nodeLatLngMap[j.id];
        if (!ll) return;
        if (isolatedNodesSet.has(j.id)) {
          L.circle(ll, {
            renderer: canvasRenderer,
            radius: zoneRadiusM,
            color: "#7c3aed",
            weight: 1.5,
            dashArray: "5,4",
            fillColor: "#7c3aed",
            fillOpacity: 0.16,
          }).addTo(overlayGroup);
        } else if (affectedNodesSet.has(j.id) || j.is_abnormal) {
          L.circle(ll, {
            renderer: canvasRenderer,
            radius: zoneRadiusM,
            color: "#dc2626",
            weight: 1.4,
            dashArray: "4,3",
            fillColor: "#ef4444",
            fillOpacity: 0.18,
          }).addTo(overlayGroup);
        }
      });
    }

    // 2. EPANET Water Distribution Pipelines Layer (honoring [VERTICES] routes)
    if (layers.pipesJunctions) {
      elements.pipes.forEach((pipe) => {
        const ll1 = nodeLatLngMap[pipe.start_node];
        const ll2 = nodeLatLngMap[pipe.end_node];
        if (!ll1 || !ll2) return;

        const routePts = Array.isArray(pipe.route_latlngs) && pipe.route_latlngs.length >= 2
          ? pipe.route_latlngs.map((pt) => L.latLng(pt[0], pt[1]))
          : [ll1, ll2];

        const isBurst = pipe.id === burstPipeId;
        const cand = candMap[pipe.id];
        const isIsolated = isolatedPipesSet.has(pipe.id);
        const isRepaired = !strategyOverlay && hState.phase === "repaired";
        const isSelPipe = selectedPipe === pipe.id;

        let pColor = "#0284c7";
        let dash = null;
        if (isBurst && !isIsolated) pColor = "#dc2626";
        else if (isIsolated) { pColor = "#7c3aed"; dash = "7,5"; }
        else if (cand) { pColor = "#ea580c"; dash = "9,4"; }
        else if (isRepaired) pColor = "#10b981";

        const baseW = isVeryDense ? 2.2 : (pipe.pipe_class === "trunk" ? 5.2 : (pipe.pipe_class === "distribution" ? 3.8 : 2.6));
        const weight = isSelPipe ? baseW + 2.5 : (isBurst || cand ? baseW + 1.5 : baseW);

        if (!isVeryDense) {
          L.polyline(routePts, {
            renderer: canvasRenderer,
            color: "#ffffff",
            weight: weight + 2.5,
            opacity: 0.9,
            interactive: false,
          }).addTo(overlayGroup);
        }

        L.polyline(routePts, {
          renderer: canvasRenderer,
          color: isSelPipe ? "#eab308" : pColor,
          weight,
          dashArray: dash,
          opacity: 0.95,
        })
          .bindTooltip(`Pipe ${pipe.id} (${pipe.diameter_mm || pipe.diameter}mm · ${pipe.current_flow_lps ?? 0} L/s)`, { sticky: true })
          .on("click", () => { if (isMainMap) this.selectMapPipe(pipe.id); })
          .addTo(overlayGroup);

        const midIdx = Math.floor(routePts.length / 2);
        const midLL = routePts.length > 2
          ? routePts[midIdx]
          : L.latLng((ll1.lat + ll2.lat) / 2, (ll1.lng + ll2.lng) / 2);

        const inlineClosed = Array.from(closedValvesSet).some((v) => v === pipe.id || v.startsWith(`${pipe.id} (`));
        if (inlineClosed) {
          L.marker(midLL, {
            icon: L.divIcon({
              className: "",
              html: `<div style="background:#dc2626;color:#fff;border:1.5px solid #fff;border-radius:4px;padding:1px 5px;font-size:9.5px;font-weight:800;box-shadow:0 1px 4px rgba(0,0,0,0.3);white-space:nowrap;">✕ ${this.escapeHtml(pipe.id)} Gate</div>`,
              iconSize: [68, 16],
              iconAnchor: [34, 8],
            }),
          }).bindTooltip(`Closed Isolation Gate on Pipe ${this.escapeHtml(pipe.id)}`).addTo(overlayGroup);
        }

        if (isBurst && !isIsolated) {
          L.marker(midLL, {
            icon: L.divIcon({
              className: "",
              html: `<div style="background:#fee2e2;border:2px solid #dc2626;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-size:13px;box-shadow:0 2px 6px rgba(220,38,38,0.4);" title="Simulated Ground-Truth Burst Pipe">💥</div>`,
              iconSize: [24, 24],
              iconAnchor: [12, 12],
            }),
          }).on("click", () => { if (isMainMap) this.selectMapPipe(pipe.id); }).addTo(overlayGroup);
        } else if (cand) {
          L.marker(midLL, {
            icon: L.divIcon({
              className: "",
              html: `<div style="background:#ea580c;color:#fff;padding:1px 5px;border-radius:4px;font-size:9.5px;font-weight:700;white-space:nowrap;border:1px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.25);">Cand #${cand.rank} ${this.escapeHtml(pipe.id)} (${cand.matching_error}m)</div>`,
              iconSize: [86, 18],
              iconAnchor: [43, 9],
            }),
          }).on("click", () => { if (isMainMap) this.selectMapPipe(pipe.id); }).addTo(overlayGroup);
        } else if (layers.pipeIds && (!isVeryDense && (!isDense || isSelPipe || pipe.pipe_class === "trunk"))) {
          L.marker(midLL, {
            interactive: true,
            icon: L.divIcon({
              className: "",
              html: `<div class="gis-pipe-label ${isDense ? 'dense' : ''}" style="border-color:${pColor};color:${pColor};">${this.escapeHtml(pipe.id)}</div>`,
              iconSize: [isDense ? 28 : 34, 15],
              iconAnchor: [isDense ? 14 : 17, 7],
            }),
          }).on("click", () => { if (isMainMap) this.selectMapPipe(pipe.id); }).addTo(overlayGroup);
        }
      });
    }

    // 3. Verified Service Connections (ONLY confirmed non-synthetic records) & Optional Simulated Node Allocations
    const showSimAllocs = isMainMap && Boolean(layers.simulatedAllocations);
    const verifiedAndShownBuildings = buildings.filter((b) => {
      if (b.connection_kind === "confirmed" && !b.is_synthetic) return true;
      return showSimAllocs;
    });

    const byNode = {};
    verifiedAndShownBuildings.forEach((b) => {
      if (!byNode[b.connected_node]) byNode[b.connected_node] = [];
      byNode[b.connected_node].push(b);
    });

    const bRadDeg = isVeryDense ? 0.00018 : (isDense ? 0.00032 : 0.00045);
    const bPositions = [];
    Object.keys(byNode).forEach((nodeId, nIdx) => {
      const nLL = nodeLatLngMap[nodeId];
      if (!nLL) return;
      const items = byNode[nodeId];
      const baseAngle = (nIdx * 0.85) + 0.4;
      items.forEach((b, k) => {
        const angle = baseAngle + (2 * Math.PI * k) / Math.max(1, items.length);
        const ring = k < 4 ? 1 : 1.4;
        const r = bRadDeg * ring;
        const bLL = L.latLng(nLL.lat + Math.sin(angle) * r, nLL.lng + Math.cos(angle) * r);
        bPositions.push({ b, bLL, nLL });
      });
    });

    bPositions.forEach(({ b, bLL, nLL }) => {
      const m = this.getBuildingMeta(b.building_type);
      if (filterType !== "All" && b.building_type !== filterType) return;
      const isNodeSel = selectedNode && selectedNode === b.connected_node;
      const isVerified = b.connection_kind === "confirmed" && !b.is_synthetic;

      L.polyline([nLL, bLL], {
        renderer: canvasRenderer,
        color: isNodeSel ? "#eab308" : (isVerified ? "#0f766e" : "#7c3aed"),
        weight: isNodeSel ? 2.5 : (isVerified ? 2.0 : 1.3),
        dashArray: isVerified ? null : "4,3",
        opacity: isVerified ? 0.9 : 0.72,
        interactive: false,
      }).addTo(overlayGroup);

      const isHouse = b.building_type === "House";
      const pinHtml = `
        <div class="gis-building-pin">
          <div class="gis-building-badge ${isHouse ? 'house-pin dense' : ''} ${!isVerified ? 'simulated-badge' : ''}" style="border-color:${isVerified ? m.color : '#7c3aed'};">${m.icon}</div>
          ${!isHouse ? `<span class="gis-building-caption">${this.escapeHtml(b.name)}${isVerified ? "" : " (Sim)"}</span>` : ""}
        </div>
      `;
      L.marker(bLL, {
        icon: L.divIcon({
          className: "",
          html: pinHtml,
          iconSize: [isHouse ? 16 : 96, isHouse ? 16 : 36],
          iconAnchor: [isHouse ? 8 : 48, 10],
        }),
      })
        .bindTooltip(`${m.icon} ${b.name} (${isVerified ? 'Verified Service Link' : 'Simulated Node Allocation'}) · Node ${b.connected_node}`)
        .on("click", () => { if (isMainMap) this.showBuildingInspector(b); })
        .addTo(overlayGroup);
    });

    // 4. Valves, Pumps & Sensors Layer
    if (layers.valvesPumpsSensors) {
      (elements.pumps || []).forEach((pump) => {
        const u = nodeLatLngMap[pump.start_node];
        const v = nodeLatLngMap[pump.end_node];
        if (!u || !v) return;
        const mid = L.latLng((u.lat + v.lat) / 2, (u.lng + v.lng) / 2);
        L.marker(mid, {
          icon: L.divIcon({
            className: "",
            html: `<div class="gis-building-badge" style="border-color:#0d9488;width:22px;height:22px;font-size:12px;" title="Pump ${this.escapeHtml(pump.id)}">⚙️</div>`,
            iconSize: [22, 22],
            iconAnchor: [11, 11],
          }),
        }).bindPopup(`<strong>⚙️ Pumping Station: ${this.escapeHtml(pump.id)}</strong><br>${pump.start_node} → ${pump.end_node}`).addTo(overlayGroup);
      });

      (elements.valves || []).forEach((valve) => {
        const u = nodeLatLngMap[valve.start_node];
        const v = nodeLatLngMap[valve.end_node];
        if (!u || !v) return;
        const mid = L.latLng((u.lat + v.lat) / 2, (u.lng + v.lng) / 2);
        const isClosed = closedValvesSet.has(valve.id);
        L.marker(mid, {
          icon: L.divIcon({
            className: "",
            html: `<div style="background:${isClosed ? '#dc2626' : '#f59e0b'};color:#fff;border:1.5px solid #fff;border-radius:4px;padding:1px 4px;font-size:9.5px;font-weight:800;box-shadow:0 1px 4px rgba(0,0,0,0.3);white-space:nowrap;">${isClosed ? '✕ ' : '⋈ '}${this.escapeHtml(valve.id)}</div>`,
            iconSize: [36, 16],
            iconAnchor: [18, 8],
          }),
        }).bindPopup(`<strong>Valve ${this.escapeHtml(valve.id)} (${valve.valve_type})</strong><br>Status: ${isClosed ? 'CLOSED (Simulated)' : valve.status}`).addTo(overlayGroup);
      });

      (elements.sensors || []).forEach((sen) => {
        const nLL = nodeLatLngMap[sen.node_id];
        if (!nLL) return;
        const isAlert = affectedNodesSet.has(sen.node_id) || sen.status === "alert";
        L.circleMarker(nLL, {
          renderer: canvasRenderer,
          radius: isVeryDense ? 4 : 9,
          color: isAlert ? "#dc2626" : "#06b6d4",
          weight: 2,
          fillOpacity: 0,
        }).bindTooltip(`📡 ${sen.sensor_id}: ${overlayPressures ? (overlayPressures[sen.node_id] ?? sen.pressure) : sen.pressure}m`).addTo(overlayGroup);
      });
    }

    // 5. Junction Nodes, Reservoirs & Tanks Layer
    if (layers.pipesJunctions) {
      nodes.forEach((node) => {
        const ll = nodeLatLngMap[node.id];
        if (!ll) return;
        const isSel = selectedNode === node.id;

        if (node.type === "reservoir") {
          L.marker(ll, {
            icon: L.divIcon({
              className: "",
              html: `<div class="gis-building-pin"><div class="gis-building-badge" style="border-color:#10b981;background:#ecfdf5;">🌊</div>${layers.nodeIds ? `<span class="gis-building-caption">${this.escapeHtml(node.id)}${isDense ? "" : " (Reservoir)"}</span>` : ""}</div>`,
              iconSize: [isDense ? 48 : 74, 34],
              iconAnchor: [isDense ? 24 : 37, 14],
            }),
          }).bindPopup(`<strong>🌊 Reservoir ${this.escapeHtml(node.id)}</strong><br>Base Head: ${node.base_head} m`).addTo(overlayGroup);
        } else if (node.type === "tank") {
          L.marker(ll, {
            icon: L.divIcon({
              className: "",
              html: `<div class="gis-building-pin"><div class="gis-building-badge" style="border-color:#f59e0b;background:#fffbeb;">🗼</div>${layers.nodeIds ? `<span class="gis-building-caption">${this.escapeHtml(node.id)}${isDense ? "" : " (Tank)"}</span>` : ""}</div>`,
              iconSize: [isDense ? 48 : 70, 34],
              iconAnchor: [isDense ? 24 : 35, 14],
            }),
          }).bindPopup(`<strong>🗼 Overhead Tank ${this.escapeHtml(node.id)}</strong><br>Elevation: ${node.elevation} m · Init Level: ${node.init_level} m`).addTo(overlayGroup);
        } else {
          const isIso = isolatedNodesSet.has(node.id);
          const isAbn = affectedNodesSet.has(node.id) || node.is_abnormal;
          const isRep = !strategyOverlay && hState.phase === "repaired";
          let fill = "#0284c7";
          if (isSel) fill = "#eab308";
          else if (isIso) fill = "#7c3aed";
          else if (isAbn) fill = "#dc2626";
          else if (isRep) fill = "#10b981";

          const marker = L.circleMarker(ll, {
            renderer: canvasRenderer,
            radius: isVeryDense ? 3.2 : (isSel ? 8.5 : (isDense ? 4.8 : 6.5)),
            color: "#ffffff",
            weight: isVeryDense ? 0.8 : (isDense ? 1.3 : 1.8),
            fillColor: fill,
            fillOpacity: 0.96,
          })
            .on("click", () => { if (isMainMap) this.selectMapNode(node.id); })
            .addTo(overlayGroup);

          if (layers.nodeIds && (!isVeryDense || isSel || isAbn || isIso)) {
            marker.bindTooltip(`${node.id}`, {
              permanent: !isVeryDense && (elements.junctions.length <= 42 || isSel),
              direction: "top",
              offset: [0, -5],
              className: `gis-node-tooltip ${isDense ? "dense" : ""}`,
            });
          } else {
            marker.bindTooltip(`Node ${node.id} (${overlayPressures ? (overlayPressures[node.id] ?? "--") : (node.current_pressure ?? "--")} m)`);
          }
        }
      });
    }

    // 6. Citizen Complaints & Spatial Clusters Overlay (real submitted lat/lon)
    const isComplaintsMap = targetContainerId === "complaintsGisMap";
    if ((isMainMap || isComplaintsMap) && Array.isArray(this.state.complaints) && this.state.complaints.length) {
      if (isComplaintsMap && Array.isArray(this.state.complaintClusters)) {
        this.state.complaintClusters.forEach((cl) => {
          if (!cl.common_incident_alert || cl.center_lat === undefined || cl.center_lon === undefined) return;
          L.circle(L.latLng(Number(cl.center_lat), Number(cl.center_lon)), {
            renderer: canvasRenderer,
            radius: 320,
            color: "#d97706",
            weight: 2,
            dashArray: "6,4",
            fillColor: "#fbbf24",
            fillOpacity: 0.12,
          }).bindTooltip(`⚠️ Cluster ${this.escapeHtml(cl.cluster_code)}: ${cl.complaint_count} reports (~${cl.affected_households_total} households)`).addTo(overlayGroup);
        });
      }

      this.state.complaints.forEach((cmp) => {
        if (cmp.latitude === undefined || cmp.longitude === undefined) return;
        const cLL = L.latLng(Number(cmp.latitude), Number(cmp.longitude));
        const isSelCmp = Number(this.state.selectedComplaintId) === Number(cmp.id);
        const prioColor = cmp.priority === "High" ? "#dc2626" : (cmp.priority === "Medium" ? "#d97706" : "#0284c7");
        const isClosed = cmp.status === "Closed" || cmp.status === "Resolved";

        L.marker(cLL, {
          icon: L.divIcon({
            className: "",
            html: `<div style="background:${isClosed ? "#10b981" : prioColor};color:#fff;border:${isSelCmp ? "3px solid #fde047" : "2px solid #fff"};border-radius:999px;padding:2px 7px;font-size:10.5px;font-weight:800;box-shadow:0 2px 6px rgba(0,0,0,0.35);white-space:nowrap;">${isClosed ? "✓" : "📢"} ${this.escapeHtml(cmp.complaint_code.slice(-6))}</div>`,
            iconSize: [74, 22],
            iconAnchor: [37, 11],
          }),
        })
          .bindTooltip(`📢 ${cmp.complaint_code} (${cmp.priority}) · ${cmp.category_label || cmp.category} · Status: ${cmp.status}`)
          .on("click", () => {
            if (isComplaintsMap) {
              this.selectComplaint(cmp.id);
            } else {
              this.switchSection("complaints");
              setTimeout(() => this.selectComplaint(cmp.id), 120);
            }
          })
          .addTo(overlayGroup);
      });

      // Highlight nearby candidate junctions & corridor for the active investigated complaint
      const selDetail = this.state.selectedComplaintDetail;
      if (isComplaintsMap && selDetail && Number(selDetail.id) === Number(this.state.selectedComplaintId)) {
        const sLL = L.latLng(Number(selDetail.latitude), Number(selDetail.longitude));
        L.circle(sLL, {
          renderer: canvasRenderer,
          radius: 450,
          color: "#0284c7",
          weight: 1.5,
          dashArray: "4,4",
          fillOpacity: 0.04,
        }).addTo(overlayGroup);
        const inv = selDetail.investigation || {};
        (inv.candidate_junctions || []).slice(0, 3).forEach((cj) => {
          const jLL = nodeLatLngMap[cj.node_id];
          if (jLL) {
            L.polyline([sLL, jLL], {
              renderer: canvasRenderer,
              color: "#f59e0b",
              weight: 2,
              dashArray: "5,5",
            }).bindTooltip(`Candidate Junction ${cj.node_id} (${cj.distance_m}m)`).addTo(overlayGroup);
          }
        });
      }
    }

    const allLatLngs = Object.values(nodeLatLngMap);
    if (allLatLngs.length) {
      const bounds = L.latLngBounds(allLatLngs);
      this.state.leafletBounds[targetContainerId] = bounds;
      if (!isSameNetwork || forceFit) {
        map.invalidateSize();
        map.fitBounds(bounds, { padding: [36, 36] });
      }
    }
  }

  // ==========================================
  // Sensor Monitoring & Charts
  // ==========================================
  initCharts() {
    const pCanvas = document.getElementById("pressureChart");
    const fCanvas = document.getElementById("flowChart");
    if (!pCanvas || !fCanvas) return;

    this.state.pressureChart = new Chart(pCanvas, {
      type: "line",
      data: {
        labels: [],
        datasets: [
          {
            label: "Sensor 1 (Head m)",
            data: [],
            borderColor: "#0284c7",
            backgroundColor: "rgba(2, 132, 199, 0.12)",
            tension: 0.3,
            fill: true,
            pointRadius: 3,
          },
          {
            label: "Sensor 2 (Head m)",
            data: [],
            borderColor: "#10b981",
            backgroundColor: "rgba(16, 185, 129, 0.08)",
            tension: 0.3,
            pointRadius: 3,
          },
          {
            label: "Sensor 3 (Head m)",
            data: [],
            borderColor: "#f59e0b",
            backgroundColor: "rgba(245, 158, 11, 0.08)",
            tension: 0.3,
            pointRadius: 3,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        plugins: {
          legend: { position: "top" },
          tooltip: {
            mode: "index",
            intersect: false,
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${Number(ctx.parsed.y).toFixed(2)} m`
            }
          },
        },
        scales: {
          x: {
            title: { display: true, text: "Timestamp" },
            ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 6 }
          },
          y: {
            title: { display: true, text: "Pressure Head (m)" },
            grace: "5%",
          },
        },
      },
    });

    this.state.flowChart = new Chart(fCanvas, {
      type: "line",
      data: {
        labels: [],
        datasets: [
          {
            label: "Main Arterial Flow (L/s)",
            data: [],
            borderColor: "#0ea5e9",
            backgroundColor: "rgba(14, 165, 233, 0.12)",
            tension: 0.3,
            fill: true,
            pointRadius: 3,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: { duration: 250 },
        plugins: {
          legend: { position: "top" },
          tooltip: {
            mode: "index",
            intersect: false,
            callbacks: {
              label: (ctx) => `${ctx.dataset.label}: ${Number(ctx.parsed.y).toFixed(1)} L/s`
            }
          },
        },
        scales: {
          x: {
            title: { display: true, text: "Timestamp" },
            ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 6 }
          },
          y: {
            title: { display: true, text: "Discharge (L/s)" },
            grace: "5%",
          },
        },
      },
    });
  }

  bindMonitoringEvents() {
    const startBtn = document.getElementById("startMonitoringBtn");
    const stopBtn = document.getElementById("stopMonitoringBtn");
    const csvInput = document.getElementById("sensorCsvInput");

    if (startBtn) {
      startBtn.addEventListener("click", async () => {
        try {
          await fetch(`${this.apiBase}/api/monitoring/start`, { method: "POST" });
          this.state.monitoringActive = true;
          startBtn.disabled = true;
          stopBtn.disabled = false;
          document.getElementById("monitoringSourceBadge").textContent = "Source: Live Virtual Stream";
          document.getElementById("ovMonitoringStatus").textContent = "Streaming";
          this.showToast("Live real-time sensor feed started.", "info");
          this.startRealtimeStream();
        } catch (err) {
          this.showToast("Failed to start monitoring feed.", "error");
        }
      });
    }

    if (stopBtn) {
      stopBtn.addEventListener("click", async () => {
        try {
          await fetch(`${this.apiBase}/api/monitoring/stop`, { method: "POST" });
          this.state.monitoringActive = false;
          startBtn.disabled = false;
          stopBtn.disabled = true;
          document.getElementById("monitoringSourceBadge").textContent = "Source: Standby";
          document.getElementById("ovMonitoringStatus").textContent = "Standby";
          this.stopRealtimeStream();
          this.showToast("Monitoring feed stopped.", "info");
        } catch (err) {
          this.showToast("Failed to stop monitoring feed.", "error");
        }
      });
    }

    if (csvInput) {
      csvInput.addEventListener("change", async (e) => {
        if (!e.target.files.length) return;
        const formData = new FormData();
        formData.append("file", e.target.files[0]);
        try {
          const res = await fetch(`${this.apiBase}/api/monitoring/csv`, { method: "POST", body: formData });
          if (!res.ok) {
            const err = await res.json();
            throw new Error(err.detail || "CSV error");
          }
          const data = await res.json();
          this.showToast(`Loaded ${data.rows_processed} CSV observations successfully!`, "success");
          document.getElementById("monitoringSourceBadge").textContent = "Source: CSV Upload";

          const banner = document.getElementById("csvStatusBanner");
          const title = document.getElementById("csvStatusTitle");
          const desc = document.getElementById("csvStatusDesc");
          if (banner && desc) {
            banner.style.display = "flex";
            title.textContent = `CSV Observations Loaded (${data.rows_processed} Readings)`;
            desc.textContent = `Validated sensors: ${data.unique_sensors.join(", ")} | Time Span: ${data.time_span.start} to ${data.time_span.end}`;
            if (data.warnings && data.warnings.length) {
              desc.textContent += ` | Warnings: ${data.warnings.join("; ")}`;
            }
          }

          if (data.preview) {
            this.updateRealtimeCharts(data.preview);
          }
        } catch (err) {
          this.showToast(`CSV error: ${err.message}`, "error");
        }
      });
    }

    const loadDemoCsvBtn = document.getElementById("loadDemoCsvBtn");
    if (loadDemoCsvBtn) {
      loadDemoCsvBtn.addEventListener("click", async () => {
        try {
          const resp = await fetch("sample_sensors.csv");
          if (!resp.ok) throw new Error("Could not find sample_sensors.csv in frontend directory");
          const blob = await resp.blob();
          const file = new File([blob], "sample_sensors.csv", { type: "text/csv" });
          const formData = new FormData();
          formData.append("file", file);

          const res = await fetch(`${this.apiBase}/api/monitoring/csv`, { method: "POST", body: formData });
          if (!res.ok) {
            const err = await res.json();
            throw new Error(err.detail || "CSV error");
          }
          const data = await res.json();
          this.showToast(`Loaded ${data.rows_processed} demo CSV observations!`, "success");
          document.getElementById("monitoringSourceBadge").textContent = "Source: Demo CSV";

          const banner = document.getElementById("csvStatusBanner");
          const title = document.getElementById("csvStatusTitle");
          const desc = document.getElementById("csvStatusDesc");
          if (banner && desc) {
            banner.style.display = "flex";
            title.textContent = `Demo CSV Loaded (${data.rows_processed} Readings)`;
            desc.textContent = `Validated sensors: ${data.unique_sensors.join(", ")} | Time Span: ${data.time_span.start} to ${data.time_span.end}`;
            if (data.warnings && data.warnings.length) {
              desc.textContent += ` | Warnings: ${data.warnings.join("; ")}`;
            }
          }

          if (data.preview) {
            this.updateRealtimeCharts(data.preview);
          }
        } catch (err) {
          this.showToast(`Error loading demo CSV: ${err.message}`, "error");
        }
      });
    }
  }

  startRealtimeStream() {
    // Attempt WebSocket connection first
    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsHost = window.location.hostname === "127.0.0.1" || window.location.hostname === "localhost"
      ? "127.0.0.1:8000"
      : `${window.location.hostname}:8000`;
    const wsUrl = `${wsProto}//${wsHost}/ws/monitoring`;

    try {
      this.state.ws = new WebSocket(wsUrl);

      this.state.ws.onmessage = (event) => {
        if (!this.state.monitoringActive) return;
        try {
          const data = JSON.parse(event.data);
          this.updateRealtimeCharts(data);
        } catch (e) {
          console.error("WebSocket message parse error:", e);
        }
      };

      this.state.ws.onerror = () => {
        // Fallback to high-frequency polling
        this.fallbackPolling();
      };

      this.state.ws.onclose = () => {
        if (this.state.monitoringActive) {
          this.fallbackPolling();
        }
      };
    } catch (_) {
      this.fallbackPolling();
    }
  }

  fallbackPolling() {
    if (this.state.monitoringTimer) clearInterval(this.state.monitoringTimer);
    this.state.monitoringTimer = setInterval(async () => {
      if (!this.state.monitoringActive) return;
      await this.fetchReadings();
    }, 1500);
  }

  stopRealtimeStream() {
    if (this.state.ws) {
      this.state.ws.close();
      this.state.ws = null;
    }
    if (this.state.monitoringTimer) {
      clearInterval(this.state.monitoringTimer);
      this.state.monitoringTimer = null;
    }
  }

  async fetchReadings() {
    try {
      const res = await fetch(`${this.apiBase}/api/monitoring/readings`);
      if (res.ok) {
        const data = await res.json();
        this.updateRealtimeCharts(data);
      }
    } catch (e) {
      console.warn("Readings poll error:", e);
    }
  }

  formatTimestamp(ts) {
    if (!ts) {
      const now = new Date();
      return now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    }
    try {
      const d = new Date(ts);
      if (!isNaN(d.getTime())) {
        return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
      }
      return String(ts);
    } catch (_) {
      return String(ts);
    }
  }

  updateRealtimeCharts(data) {
    if (!this.state.pressureChart || !this.state.flowChart) return;

    let sensors = [];
    let flowLps = 125.0;
    let rawTs = null;

    if (Array.isArray(data)) {
      sensors = data;
      flowLps = 125.0 + (Math.random() * 4 - 2);
      rawTs = sensors[0]?.timestamp;
    } else if (data && typeof data === "object") {
      sensors = data.sensors || [];
      flowLps = data.flow_lps != null ? data.flow_lps : 125.0;
      rawTs = data.timestamp || (sensors[0] ? sensors[0].timestamp : null);
    }

    if (!sensors.length) return;

    const timeLabel = this.formatTimestamp(rawTs);

    // 1. Update Pressure Chart
    const pChart = this.state.pressureChart;
    const s1 = sensors[0];
    const s2 = sensors.length > 1 ? sensors[1] : sensors[0];
    const s3 = sensors.length > 2 ? sensors[2] : null;

    if (s1 && s1.sensor_id) pChart.data.datasets[0].label = `${s1.sensor_id} (Node ${s1.node_id})`;
    if (s2 && s2.sensor_id) pChart.data.datasets[1].label = `${s2.sensor_id} (Node ${s2.node_id})`;
    if (s3 && s3.sensor_id && pChart.data.datasets[2]) {
      pChart.data.datasets[2].label = `${s3.sensor_id} (Node ${s3.node_id})`;
    }

    pChart.data.labels.push(timeLabel);
    pChart.data.datasets[0].data.push(s1 ? parseFloat(Number(s1.pressure).toFixed(2)) : null);
    pChart.data.datasets[1].data.push(s2 ? parseFloat(Number(s2.pressure).toFixed(2)) : null);
    if (pChart.data.datasets[2]) {
      pChart.data.datasets[2].data.push(s3 ? parseFloat(Number(s3.pressure).toFixed(2)) : null);
    }

    const MAX_POINTS = 15;
    if (pChart.data.labels.length > MAX_POINTS) {
      pChart.data.labels.shift();
      pChart.data.datasets.forEach((ds) => ds.data.shift());
    }
    pChart.update();

    // 2. Update Flow Chart
    const fChart = this.state.flowChart;
    fChart.data.labels.push(timeLabel);
    fChart.data.datasets[0].data.push(parseFloat(Number(flowLps).toFixed(1)));

    if (fChart.data.labels.length > MAX_POINTS) {
      fChart.data.labels.shift();
      fChart.data.datasets[0].data.shift();
    }
    fChart.update();

    // 3. Update Table with synchronized formatted timestamps and matching pressures
    this.renderReadingsTable(sensors);
  }

  renderReadingsTable(readings) {
    const tbody = document.getElementById("sensorDataTableBody");
    if (!tbody || !readings || !readings.length) return;

    tbody.innerHTML = readings.slice(0, 16).map((r) => {
      const formattedTime = this.formatTimestamp(r.timestamp);
      const isAlert = r.status === "alert" || r.status === "abnormal";
      return `
        <tr>
          <td><span style="font-family:monospace; font-weight:600;">${formattedTime}</span></td>
          <td><strong>${r.sensor_id}</strong></td>
          <td>Node ${r.node_id}</td>
          <td><strong>${Number(r.pressure).toFixed(2)}</strong> m</td>
          <td><span class="badge badge-neutral">${r.source || "virtual_sensor"}</span></td>
          <td><span class="badge ${isAlert ? 'badge-critical' : 'badge-success'}">${isAlert ? 'Abnormal Drop' : 'Normal'}</span></td>
        </tr>
      `;
    }).join("");
  }

  // ==========================================
  // Critical Facilities
  // ==========================================
  bindFacilityModalEvents() {
    const openBtn = document.getElementById("addFacilityModalBtn");
    const modal = document.getElementById("addFacilityModal");
    const closeBtn = document.getElementById("closeAddFacilityModalBtn");
    const cancelBtn = document.getElementById("cancelAddFacilityBtn");
    const form = document.getElementById("addFacilityForm");

    const closeModal = () => {
      if (modal) modal.style.display = "none";
      if (form) form.reset();
    };

    if (openBtn && modal) {
      openBtn.addEventListener("click", () => {
        if (this.state.networkElements && this.state.networkElements.junctions) {
          this.populateFacilityJunctionSelect(this.state.networkElements.junctions);
        }
        modal.style.display = "flex";
      });
    }
    if (closeBtn) closeBtn.addEventListener("click", closeModal);
    if (cancelBtn) cancelBtn.addEventListener("click", closeModal);

    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = document.getElementById("newFacName").value.trim();
        const facility_type = document.getElementById("newFacType").value;
        const connected_junction = document.getElementById("newFacJunction").value;
        const required_pressure = parseFloat(document.getElementById("newFacPressure").value) || 20.0;
        const priority = document.getElementById("newFacPriority").value;
        if (!name || !connected_junction) {
          this.showToast("Please select a junction and enter a facility name.", "warning");
          return;
        }
        try {
          const res = await fetch(`${this.apiBase}/api/facilities`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              name,
              facility_type,
              connected_junction,
              required_pressure,
              priority,
            }),
          });
          if (!res.ok) throw new Error("Failed to save facility");
          this.showToast(`Facility "${name}" connected to Node ${connected_junction}!`, "success");
          closeModal();
          await this.loadFacilities();
          await this.loadNetworkElements();
        } catch (err) {
          this.showToast(err.message || "Error saving facility", "error");
        }
      });
    }

    const importInput = document.getElementById("importFacilitiesFileInput");
    if (importInput) {
      importInput.addEventListener("change", async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        const fd = new FormData();
        fd.append("file", file);
        try {
          const res = await fetch(`${this.apiBase}/api/facilities/import`, {
            method: "POST",
            body: fd,
          });
          if (!res.ok) {
            const err = await res.json();
            throw new Error(err.detail || "Facility import failed");
          }
          const out = await res.json();
          this.showToast(`Imported ${out.imported_count} confirmed facilities onto network nodes!`, "success");
          await this.loadFacilities();
          await this.loadNetworkElements();
        } catch (err) {
          this.showToast(`Import error: ${err.message}`, "error");
        } finally {
          importInput.value = "";
        }
      });
    }
  }

  populateFacilityJunctionSelect(junctions) {
    const sel = document.getElementById("newFacJunction");
    if (!sel || !Array.isArray(junctions)) return;
    sel.innerHTML = junctions.map((j) => `<option value="${this.escapeHtml(j.id)}">Node ${this.escapeHtml(j.id)} (Elev: ${j.elevation}m)</option>`).join("");
  }

  async loadFacilities() {
    try {
      const res = await fetch(`${this.apiBase}/api/facilities`);
      if (res.ok) {
        this.state.facilities = await res.json();
        this.renderFacilitiesTable(this.state.facilities);
      }
    } catch (e) {
      console.warn("Facilities load failed:", e);
    }
  }

  renderFacilitiesTable(facilities) {
    const tbody = document.getElementById("facilitiesTableBody");
    if (!tbody) return;
    if (!facilities.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">No facilities registered.</td></tr>';
      return;
    }
    tbody.innerHTML = facilities.map((f) => {
      const m = this.getBuildingMeta(f.facility_type);
      return `
        <tr>
          <td><strong>${m.icon} ${this.escapeHtml(f.name)}</strong></td>
          <td><span class="building-chip ${m.chipClass}">${this.escapeHtml(f.facility_type)}</span></td>
          <td><strong>Node ${this.escapeHtml(f.connected_junction)}</strong></td>
          <td><strong>${f.required_pressure}</strong> m</td>
          <td><span class="badge ${f.priority === 'Critical' ? 'badge-critical' : (f.priority === 'High' ? 'badge-warning' : 'badge-info')}">${this.escapeHtml(f.priority)}</span></td>
          <td>
            <button class="btn btn-sm btn-outline text-red" onclick="app.deleteFacility(${f.id})">Delete</button>
          </td>
        </tr>
      `;
    }).join("");
  }

  async deleteFacility(id) {
    try {
      await fetch(`${this.apiBase}/api/facilities/${id}`, { method: "DELETE" });
      this.showToast("Critical facility deleted.", "info");
      await this.loadFacilities();
      await this.loadNetworkElements();
    } catch (err) {
      this.showToast("Delete failed", "error");
    }
  }

  // ==========================================
  // Burst Simulation, Detection & Localisation
  // ==========================================
  bindBurstEvents() {
    const form = document.getElementById("burstSimForm");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const pipeId = document.getElementById("burstPipeSelect").value;
        const leakArea = parseFloat(document.getElementById("leakAreaInput").value);
        const dischargeCoeff = parseFloat(document.getElementById("dischargeCoeffInput").value);

        if (!pipeId) {
          this.showToast("Please choose a pipeline first.", "warning");
          return;
        }

        const btn = document.getElementById("runBurstSimBtn");
        btn.disabled = true;
        btn.textContent = "Injecting Leak...";

        try {
          const res = await fetch(`${this.apiBase}/api/burst/simulate`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ pipe_id: pipeId, leak_area: leakArea, discharge_coeff: dischargeCoeff }),
          });

          if (!res.ok) throw new Error("Burst simulation failed");
          const scenario = await res.json();
          const targetPipe = scenario.pipe_id || pipeId;
          this.state.activeScenarioId = scenario.scenario_id;
          this.state.activeScenarioPipe = targetPipe;

          this.showToast(`Simulated burst activated on Pipe ${targetPipe}! Notice pressure drop in Monitoring.`, "warning");

          const targetBadge = document.getElementById("decisionTargetPipe");
          if (targetBadge) targetBadge.textContent = `Candidate Pipe ${targetPipe}`;

          document.getElementById("ovLatestDetection").textContent = "Burst Active";
          document.getElementById("ovLatestDetectionTime").textContent = `Pipe ${targetPipe}`;

          // Immediately update monitoring data, charts, and GIS maps
          await this.fetchReadings();
          await this.loadNetworkElements();
          const burstSelAfter = document.getElementById("burstPipeSelect");
          if (burstSelAfter) burstSelAfter.value = targetPipe;
          const decSelAfter = document.getElementById("decisionPipeSelect");
          if (decSelAfter) decSelAfter.value = targetPipe;
        } catch (err) {
          this.showToast(`Burst injection error: ${err.message}`, "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "Inject Simulated Burst";
        }
      });
    }

    const detectBtn = document.getElementById("runDetectionBtn");
    if (detectBtn) {
      detectBtn.addEventListener("click", async () => {
        try {
          const res = await fetch(`${this.apiBase}/api/detection/run`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scenario_id: this.state.activeScenarioId }),
          });
          const data = await res.json();

          const banner = document.getElementById("detectionAlertBanner");
          if (banner) {
            banner.style.display = "flex";
            document.getElementById("detectionAlertTitle").textContent = data.status === "abnormal_detected" ? "Possible Pipe Burst Detected" : "Normal Operational State";
            document.getElementById("detectionAlertDesc").textContent = data.message;
          }
          this.showToast(data.message, data.status === "abnormal_detected" ? "warning" : "info");
        } catch (err) {
          this.showToast("Detection request failed", "error");
        }
      });
    }

    const localiseBtn = document.getElementById("runLocalisationBtn");
    if (localiseBtn) {
      localiseBtn.addEventListener("click", async () => {
        localiseBtn.disabled = true;
        localiseBtn.textContent = "Computing Residuals...";
        try {
          const res = await fetch(`${this.apiBase}/api/localisation/run`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scenario_id: this.state.activeScenarioId, top_k: 3 }),
          });

          if (!res.ok) throw new Error("Localisation computation failed");
          const data = await res.json();

          this.state.candidates = data.top_candidates;
          this.renderCandidatesTable(data.top_candidates);

          const expCard = document.getElementById("localisationExplanationCard");
          const expText = document.getElementById("localisationExplanationText");
          if (expCard && expText) {
            expCard.style.display = "block";
            expText.textContent = data.explanation;
          }

          await this.loadNetworkElements();
          this.showToast("Candidate-based burst localisation completed!", "success");
        } catch (err) {
          this.showToast("Localisation failed", "error");
        } finally {
          localiseBtn.disabled = false;
          localiseBtn.textContent = "2. Run Localisation";
        }
      });
    }
  }

  renderCandidatesTable(candidates) {
    const tbody = document.getElementById("candidatesTableBody");
    if (!tbody) return;
    tbody.innerHTML = candidates.map((c) => `
      <tr>
        <td><strong>#${c.rank}</strong></td>
        <td><strong>Pipe ${c.pipe_id}</strong></td>
        <td>${c.matching_error.toFixed(3)} m</td>
        <td><span class="badge ${c.rank === 1 ? 'badge-success' : 'badge-neutral'}">${c.confidence_score.toFixed(1)}%</span></td>
        <td><span class="badge ${c.rank === 1 ? 'badge-critical' : 'badge-warning'}">${c.rank === 1 ? 'Primary Candidate' : 'Secondary Match'}</span></td>
      </tr>
    `).join("");
  }

  // ==========================================
  // Decision Arena
  // ==========================================
  bindDecisionEvents() {
    const compBtn = document.getElementById("runDecisionComparisonBtn");
    const approveBtn = document.getElementById("approveOptimisedBtn");

    const decSearch = document.getElementById("decisionNodeSearchInput");
    const decFilter = document.getElementById("decisionNodeFilterSelect");
    if (decSearch) {
      decSearch.addEventListener("input", () => this.renderDecisionNodeComparisons(this.state.decisionNodeComparisons));
    }
    if (decFilter) {
      decFilter.addEventListener("change", () => this.renderDecisionNodeComparisons(this.state.decisionNodeComparisons));
    }

    document.querySelectorAll(".decision-map-strat-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = parseInt(btn.getAttribute("data-strat-idx"), 10);
        this.selectDecisionMapStrategy(idx);
      });
    });

    ["stratCardDoNothing", "stratCardNearest", "stratCardOptimised"].forEach((cardId, idx) => {
      const card = document.getElementById(cardId);
      if (card) {
        card.style.cursor = "pointer";
        card.addEventListener("click", (e) => {
          if (e.target.closest("button")) return;
          this.selectDecisionMapStrategy(idx);
        });
      }
    });

    const decPipeSel = document.getElementById("decisionPipeSelect");
    if (decPipeSel) {
      decPipeSel.addEventListener("change", () => {
        if (decPipeSel.value) {
          this.state.activeScenarioPipe = decPipeSel.value;
          const targetBadge = document.getElementById("decisionTargetPipe");
          if (targetBadge) targetBadge.textContent = `Target Pipe ${decPipeSel.value}`;
        }
      });
    }

    if (compBtn) {
      compBtn.addEventListener("click", async () => {
        compBtn.disabled = true;
        compBtn.textContent = "Optimising & Simulating...";

        try {
          const selectedPipe = (document.getElementById("decisionPipeSelect")?.value || this.state.activeScenarioPipe || "").trim() || null;
          const hoursVal = parseFloat(document.getElementById("decisionHoursInput")?.value);
          const minFacRaw = document.getElementById("decisionMinFacilityPInput")?.value;
          const minFacVal = minFacRaw !== undefined && minFacRaw !== "" ? parseFloat(minFacRaw) : null;

          const res = await fetch(`${this.apiBase}/api/decision/compare`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              scenario_id: this.state.activeScenarioId,
              candidate_pipe_id: selectedPipe,
              simulation_hours: Number.isNaN(hoursVal) ? 24.0 : hoursVal,
              min_facility_pressure_override: (minFacVal !== null && !Number.isNaN(minFacVal)) ? minFacVal : null,
            }),
          });

          if (!res.ok) {
            const errBody = await res.json().catch(() => ({}));
            throw new Error(errBody.detail || "Strategy comparison failed");
          }
          const data = await res.json();
          const strats = data.strategies || [];
          if (data.evaluated_pipe) {
            this.state.activeScenarioPipe = data.evaluated_pipe;
            const targetBadge = document.getElementById("decisionTargetPipe");
            if (targetBadge) targetBadge.textContent = `Pipe ${data.evaluated_pipe}`;
            if (decPipeSel) decPipeSel.value = data.evaluated_pipe;
          }

          const fmtLoss = (s) => {
            if (!s || !s.simulation_succeeded || s.water_loss_rate_m3_h === null || s.water_loss_rate_m3_h === undefined) {
              return "Unavailable";
            }
            const tot = s.total_water_lost_m3 !== null && s.total_water_lost_m3 !== undefined ? s.total_water_lost_m3 : s.burst_water_loss;
            return `${s.water_loss_rate_m3_h} m³/h (${tot} m³)`;
          };

          const formatFacSummary = (strat) => {
            const impacts = strat.facility_impact || [];
            if (!strat.simulation_succeeded) return '<span class="badge badge-neutral">Unavailable</span>';
            if (!impacts.length) return '<span class="badge badge-neutral">None Registered</span>';
            const violatedCount = impacts.filter((i) => !i.compliant).length;
            const minP = strat.min_critical_pressure_m !== null && strat.min_critical_pressure_m !== undefined ? `${strat.min_critical_pressure_m}m` : "--";
            if (violatedCount > 0) {
              return `<span class="badge badge-critical">${violatedCount}/${impacts.length} Violated (Min ${minP})</span>`;
            }
            return `<span class="badge badge-success">All ${impacts.length} Protected (Min ${minP})</span>`;
          };

          const formatStatusBadge = (s) => {
            const st = s.optimality_status || s.status_label || (s.feasibility ? "FEASIBLE" : "INFEASIBLE");
            const cls = s.feasibility
              ? "badge-success"
              : (st === "PARTIALLY EFFECTIVE" ? "badge-warning" : "badge-critical");
            const optText = s.evaluated_combinations > 1 ? ` · ${s.evaluated_combinations} eval` : "";
            return `<span class="badge ${cls}">${s.overall_score}/100 · ${this.escapeHtml(st)}${optText}</span>`;
          };

          const updateCard = (cardId, tagId, lossId, unservedId, valvesId, nodesId, hospId, feasId, reasonId, s, fallbackTag) => {
            const card = document.getElementById(cardId);
            const tag = document.getElementById(tagId);
            if (card) card.classList.toggle("recommended", Boolean(s.is_recommended && s.feasibility));
            if (tag) {
              if (s.is_recommended && s.feasibility) {
                tag.textContent = s.optimality_status ? `Recommended · ${s.optimality_status}` : "Recommended";
                tag.className = "strategy-tag bg-green text-white";
              } else {
                tag.textContent = s.status_label || fallbackTag;
                tag.className = "strategy-tag";
              }
            }
            const lossEl = document.getElementById(lossId);
            if (lossEl) {
              lossEl.textContent = fmtLoss(s);
              lossEl.className = s.feasibility ? "text-green" : "text-red";
            }
            const unsEl = document.getElementById(unservedId);
            if (unsEl) unsEl.textContent = s.simulation_succeeded ? `${s.unserved_demand} m³` : "Unavailable";
            const valEl = document.getElementById(valvesId);
            if (valEl) valEl.textContent = (s.valves_closed && s.valves_closed.length) ? s.valves_closed.join(", ") : `None (${s.status_label || "No Closure"})`;
            const ndEl = document.getElementById(nodesId);
            if (ndEl) ndEl.textContent = s.simulation_succeeded ? `${s.affected_demand_nodes ?? 0} nodes · ${s.violation_duration_hours ?? 0} h` : "Unavailable";
            const hEl = document.getElementById(hospId);
            if (hEl) hEl.innerHTML = formatFacSummary(s);
            const fEl = document.getElementById(feasId);
            if (fEl) fEl.innerHTML = formatStatusBadge(s);
            const rEl = document.getElementById(reasonId);
            if (rEl) rEl.textContent = s.rejection_reason || (s.is_recommended ? "Best feasible hydraulic outcome." : "");
          };

          const sA = strats[0];
          const sB = strats[1];
          const sC = strats[2];
          if (sA) updateCard("stratCardDoNothing", "tagDoNothing", "lossDoNothing", "unservedDoNothing", "valvesDoNothing", "nodesDoNothing", "hospitalDoNothing", "feasibilityDoNothing", "reasonDoNothing", sA, "Baseline Burst");
          if (sB) updateCard("stratCardNearest", "tagNearest", "lossNearest", "unservedNearest", "valvesNearest", "nodesNearest", "hospitalNearest", "feasibilityNearest", "reasonNearest", sB, "Heuristic");
          if (sC) updateCard("stratCardOptimised", "tagOptimised", "lossOptimised", "unservedOptimised", "valvesOptimised", "nodesOptimised", "hospitalOptimised", "feasibilityOptimised", "reasonOptimised", sC, "Optimiser");

          const decBanner = document.getElementById("decisionFeasibilityBanner");
          if (decBanner) {
            decBanner.style.display = "flex";
            if (data.has_feasible_solution && data.recommended_strategy) {
              decBanner.className = "map-integrity-banner verified mb-3";
              decBanner.innerHTML = `<span>✅ Recommended Strategy: <strong>${this.escapeHtml(data.recommended_strategy)}</strong></span><span>${this.escapeHtml(data.explanation)}</span>`;
            } else {
              decBanner.className = "map-integrity-banner mb-3";
              decBanner.innerHTML = `<span>⚠️ NO FEASIBLE ISOLATION STRATEGY FOUND for Pipe ${this.escapeHtml(data.evaluated_pipe)}</span><span>${this.escapeHtml(data.explanation)}</span>`;
            }
          }

          this.renderDecisionAnalysisDetails(data);
          this.renderGeminiValidationPanel(data.ai_validation || {}, data.validation_warnings || []);

          this.state.decisionStrategies = strats;
          this.state.decisionNodeComparisons = data.node_comparisons || [];
          const curNodes = (this.state.networkElements && this.state.networkElements.junctions) ? this.state.networkElements.junctions.length : 0;
          if (this.state.decisionNodeComparisons.length > 0 && curNodes !== this.state.decisionNodeComparisons.length) {
            await this.loadNetworkElements();
          }
          this.renderDecisionNodeComparisons(this.state.decisionNodeComparisons);

          const recIdx = strats.findIndex((s) => s.is_recommended && s.feasibility);
          this.selectDecisionMapStrategy(recIdx >= 0 ? recIdx : 0);

          if (approveBtn) {
            approveBtn.disabled = false;
            approveBtn.textContent = data.has_feasible_solution
              ? "Approve Recommended Response & Escalate Incident"
              : "⚠️ Escalate Manual Emergency Response (No Feasible Auto-Isolation)";
          }
          this.showToast(`Decision Arena evaluated Pipe ${data.evaluated_pipe} across ${this.state.decisionNodeComparisons.length} nodes!`, data.has_feasible_solution ? "success" : "warning");
        } catch (err) {
          this.showToast(`Decision error: ${err.message}`, "error");
        } finally {
          compBtn.disabled = false;
          compBtn.textContent = "⚡ Compare 3 Strategies";
        }
      });
    }

    if (approveBtn) {
      approveBtn.addEventListener("click", async () => {
        const pipe = this.state.activeScenarioPipe || "P1";
        const linkedComplaintId = this.state.investigatingComplaintId || null;
        const linkedComplaintCode = this.state.investigatingComplaintCode || null;
        try {
          const res = await fetch(`${this.apiBase}/api/incidents`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              suspected_pipe: pipe,
              location_desc: `District 4 Arterial corridor (Pipe ${pipe})`,
              severity: "Critical",
              complaint_id: linkedComplaintId,
            }),
          });
          const incident = await res.json();
          if (linkedComplaintId) {
            this.state.investigatingComplaintId = null;
            this.state.investigatingComplaintCode = null;
          }
          const linkNote = linkedComplaintCode ? ` Linked to ${linkedComplaintCode}.` : "";
          this.showToast(`Incident ${incident.incident_code} generated and escalated to Municipal Authority!${linkNote}`, "success");
          await this.loadIncidents();
          if (typeof this.loadComplaints === "function") {
            await this.loadComplaints(true);
          }
          this.switchSection("incidents");
        } catch (err) {
          this.showToast("Failed to create incident", "error");
        }
      });
    }
  }

  selectDecisionMapStrategy(idx) {
    this.state.activeDecisionStratIdx = idx;
    document.querySelectorAll(".decision-map-strat-btn").forEach((btn) => {
      const bIdx = parseInt(btn.getAttribute("data-strat-idx"), 10);
      btn.classList.toggle("active", bIdx === idx);
    });
    const strat = (this.state.decisionStrategies || [])[idx] || null;
    if (this.state.networkElements && document.getElementById("decisionStrategyMap")) {
      this.renderNetworkSchematic(this.state.networkElements, "decisionStrategyMap", strat);
    }
  }

  renderDecisionAnalysisDetails(data) {
    const listEl = document.getElementById("decisionHighlightsList");
    const facBody = document.getElementById("decisionFacilityImpactBody");
    const strats = data.strategies || [];
    const highlights = data.comparison_highlights || [];
    if (listEl) {
      listEl.innerHTML = highlights.length
        ? highlights.map((h) => `<li>${this.escapeHtml(h)}</li>`).join("")
        : `<li>${this.escapeHtml(data.explanation || "Comparison complete.")}</li>`;
    }
    const targetStrat = strats.find((s) => s.is_recommended && s.feasibility) || strats[2] || strats[0];
    if (facBody && targetStrat) {
      const imps = targetStrat.facility_impact || [];
      if (!imps.length) {
        facBody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">No critical facilities evaluated.</td></tr>';
      } else {
        facBody.innerHTML = imps.map((f) => {
          const badge = f.compliant
            ? `<span class="badge badge-success">${this.escapeHtml(f.status)}</span>`
            : `<span class="badge badge-critical">${this.escapeHtml(f.status)} (${f.duration_below_required_hours ?? 0}h)</span>`;
          return `
            <tr>
              <td><strong>${this.escapeHtml(f.name)}</strong>${f.is_verified ? "" : ' <span class="badge badge-neutral">Sim</span>'}</td>
              <td>${this.escapeHtml(f.node_id)}</td>
              <td>${f.baseline_pressure_m ?? "--"} m</td>
              <td>${f.post_burst_pressure_m ?? "--"} m</td>
              <td><strong>${f.pressure_m ?? "--"} m</strong></td>
              <td>${f.required_pressure_m ?? "--"} m</td>
              <td>${badge}</td>
            </tr>
          `;
        }).join("");
      }
    }
  }

  renderGeminiValidationPanel(ai, warnings) {
    const badge = document.getElementById("geminiConsistencyBadge");
    const body = document.getElementById("geminiValidationBody");
    if (!body) return;
    const allWarn = warnings && warnings.length ? warnings : (ai.validation_warnings || []);
    const cStatus = ai.consistency_status || "UNAVAILABLE";

    if (badge) {
      badge.textContent = cStatus;
      badge.className = cStatus === "CONSISTENT"
        ? "badge badge-success"
        : (cStatus === "VALIDATION_WARNING" ? "badge badge-warning" : "badge badge-neutral");
    }

    const warnHtml = allWarn.length
      ? `<div class="portal-desc-box" style="border-left-color:#d97706; background:#fffbeb; color:#92400e;"><strong>Validation Warnings:</strong><ul>${allWarn.map((w) => `<li>${this.escapeHtml(w)}</li>`).join("")}</ul></div>`
      : "";

    if (!ai.enabled) {
      body.innerHTML = `
        ${warnHtml}
        <div class="badge badge-neutral mb-2">${this.escapeHtml(ai.label || "AI Validation Unavailable")}</div>
        <p class="small text-muted">
          Decision Arena calculations ran deterministically using WNTR/EPANET, NetworkX, and SciPy. Configure <code>GEMINI_API_KEY</code> in <code>backend/.env</code> to enable secondary Gemini consistency checks and plain-language explanations.
        </p>
      `;
      return;
    }

    body.innerHTML = `
      <div class="mb-2"><span class="badge badge-info">🤖 ${this.escapeHtml(ai.label || "AI-Generated Explanation")}</span></div>
      ${warnHtml}
      <div class="small" style="line-height:1.5;">
        ${ai.executive_summary ? `<p><strong>Summary:</strong> ${this.escapeHtml(ai.executive_summary)}</p>` : ""}
        ${ai.valve_selection_reasoning ? `<p class="mt-2"><strong>Valve Reasoning:</strong> ${this.escapeHtml(ai.valve_selection_reasoning)}</p>` : ""}
        ${ai.tradeoff_analysis ? `<p class="mt-2"><strong>Trade-Offs:</strong> ${this.escapeHtml(ai.tradeoff_analysis)}</p>` : ""}
        ${ai.alternative_comparison ? `<p class="mt-2"><strong>Alternative Comparison:</strong> ${this.escapeHtml(ai.alternative_comparison)}</p>` : ""}
        ${ai.facility_protection_summary ? `<p class="mt-2"><strong>Critical Facilities:</strong> ${this.escapeHtml(ai.facility_protection_summary)}</p>` : ""}
      </div>
    `;
  }

  renderDecisionNodeComparisons(rows) {
    const tbody = document.getElementById("decisionNodeComparisonBody");
    const strip = document.getElementById("decisionNodeSummaryStrip");
    if (!tbody) return;
    if (!rows || !rows.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">Run strategy comparison to compare all network nodes and buildings.</td></tr>';
      return;
    }

    const totalNodes = rows.length;
    const totalBuildings = rows.reduce((acc, r) => acc + (r.connected_buildings || []).length, 0);
    const critNodes = rows.filter((r) => r.has_critical_facility);
    const okA = rows.filter((r) => r.strategy_a_pressure_m >= r.min_required_pressure_m).length;
    const okB = rows.filter((r) => r.strategy_b_pressure_m >= r.min_required_pressure_m).length;
    const okC = rows.filter((r) => r.strategy_c_pressure_m >= r.min_required_pressure_m).length;

    if (strip) {
      strip.innerHTML = `
        <span class="badge badge-info">🔵 ${totalNodes} Network Nodes</span>
        <span class="badge badge-neutral">🏘️ ${totalBuildings} Allotted Buildings & Houses</span>
        <span class="badge badge-warning">🏥 ${critNodes.length} Critical Facility Nodes</span>
        <span class="badge badge-warning">Strat A Compliant: ${okA}/${totalNodes}</span>
        <span class="badge badge-critical">Strat B Compliant: ${okB}/${totalNodes}</span>
        <span class="badge badge-success">Strat C Compliant: ${okC}/${totalNodes}</span>
      `;
    }

    const q = (document.getElementById("decisionNodeSearchInput")?.value || "").trim().toLowerCase();
    const filter = document.getElementById("decisionNodeFilterSelect")?.value || "all";

    const filtered = rows.filter((r) => {
      const bList = r.connected_buildings || [];
      if (filter === "critical" && !r.has_critical_facility) return false;
      if (filter === "civic" && !bList.some((b) => b.building_type !== "House")) return false;
      if (filter === "houses" && !bList.some((b) => b.building_type === "House")) return false;
      if (filter === "violated") {
        const minReq = r.min_required_pressure_m || 20;
        const anyLow = r.strategy_a_pressure_m < minReq || r.strategy_b_pressure_m < minReq || r.strategy_c_pressure_m < minReq;
        if (!anyLow) return false;
      }
      if (!q) return true;
      if (String(r.node_id).toLowerCase().includes(q)) return true;
      return bList.some((b) => b.name.toLowerCase().includes(q) || b.building_type.toLowerCase().includes(q));
    });

    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">No nodes match the current filter.</td></tr>';
      return;
    }

    const pressBadge = (p, req) => {
      if (p >= req) return `<span class="badge badge-success">${p.toFixed(1)} m (OK)</span>`;
      if (p >= 12) return `<span class="badge badge-warning">${p.toFixed(1)} m (Low)</span>`;
      return `<span class="badge badge-critical">${p.toFixed(1)} m (Drop)</span>`;
    };

    tbody.innerHTML = filtered.map((r) => {
      const chips = (r.connected_buildings || []).map((b) => {
        const m = this.getBuildingMeta(b.building_type);
        return `<span class="building-chip ${m.chipClass}">${m.icon} ${this.escapeHtml(b.name)}</span>`;
      }).join("");
      return `
        <tr>
          <td>
            <strong>Node ${this.escapeHtml(r.node_id)}</strong>
            <div class="text-muted small">Elev: ${r.elevation}m</div>
          </td>
          <td>${chips || '<span class="text-muted small">—</span>'}</td>
          <td><strong>${r.min_required_pressure_m} m</strong></td>
          <td><strong>${r.nominal_pressure_m.toFixed(1)} m</strong></td>
          <td>${pressBadge(r.strategy_a_pressure_m, r.min_required_pressure_m)}</td>
          <td>${pressBadge(r.strategy_b_pressure_m, r.min_required_pressure_m)}</td>
          <td>${pressBadge(r.strategy_c_pressure_m, r.min_required_pressure_m)}</td>
        </tr>
      `;
    }).join("");
  }

  // ==========================================
  // Incidents Module
  // ==========================================
  bindIncidentEvents() {
    const refreshBtn = document.getElementById("refreshIncidentsBtn");
    if (refreshBtn) {
      refreshBtn.addEventListener("click", () => this.loadIncidents());
    }
  }

  async loadIncidents() {
    try {
      const res = await fetch(`${this.apiBase}/api/incidents`);
      if (res.ok) {
        this.state.incidents = await res.json();
        this.renderIncidentsTable(this.state.incidents);
        const active = this.state.incidents.filter(i => i.status !== "Closed");
        const critical = this.state.incidents.filter(i => i.priority === "Critical" && i.status !== "Closed");
        document.getElementById("ovActiveIncidents").textContent = active.length;
        document.getElementById("ovCriticalIncidents").textContent = `${critical.length} critical priority`;
      }
    } catch (e) {
      console.warn("Failed to load incidents:", e);
    }
  }

  renderIncidentsTable(incidents) {
    const tbody = document.getElementById("incidentsTableBody");
    if (!tbody) return;
    if (!incidents.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted">No active incidents.</td></tr>';
      return;
    }
    tbody.innerHTML = incidents.map((inc) => `
      <tr>
        <td><strong>${inc.incident_code}</strong></td>
        <td>Pipe ${inc.suspected_pipe}</td>
        <td><span class="badge ${inc.priority === 'Critical' ? 'badge-critical' : 'badge-warning'}">${inc.priority}</span></td>
        <td><strong>${inc.priority_score.toFixed(1)}</strong></td>
        <td>${inc.severity}</td>
        <td><span class="badge badge-info">${inc.status}</span></td>
        <td>${inc.detection_time.substring(11, 16)}</td>
        <td>
          ${!inc.acknowledged 
            ? `<button class="btn btn-sm btn-primary" onclick="app.acknowledgeIncident(${inc.id})">Acknowledge</button>` 
            : `<button class="btn btn-sm btn-outline" onclick="app.createWorkOrderModal(${inc.id}, '${inc.suspected_pipe}')">Dispatch WO</button>`
          }
        </td>
      </tr>
    `).join("");
  }

  async acknowledgeIncident(id) {
    try {
      const res = await fetch(`${this.apiBase}/api/incidents/${id}/acknowledge`, { method: "POST" });
      if (res.ok) {
        this.showToast("Incident acknowledged by Municipal Authority.", "success");
        await this.loadIncidents();
      }
    } catch (err) {
      this.showToast("Acknowledgement failed", "error");
    }
  }

  async createWorkOrderModal(incidentId, suspectedPipe) {
    try {
      let selectedEngId = this.state.engineers.length > 0 ? this.state.engineers[0].id : 1;
      if (this.state.engineers.length > 1) {
        const engNames = this.state.engineers.map(e => `${e.id}: ${e.name} (${e.specialty}) [${e.status}]`).join("\n");
        const selection = prompt(
          `Select Engineer ID to dispatch for Incident on Pipe ${suspectedPipe}:\n\n${engNames}`,
          selectedEngId
        );
        if (selection === null) return; // User cancelled
        const parsed = parseInt(selection);
        if (!isNaN(parsed) && this.state.engineers.some(e => e.id === parsed)) {
          selectedEngId = parsed;
        }
      }

      const res = await fetch(`${this.apiBase}/api/work-orders`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          incident_id: incidentId,
          engineer_id: selectedEngId,
          suspected_pipe: suspectedPipe,
          priority: "Critical",
          notes: "Dispatch immediate field crew to verify pipe and initiate isolation.",
        }),
      });
      const wo = await res.json();
      this.showToast(`Work Order ${wo.order_code} dispatched to ${wo.engineer_name || 'Field Engineer'}!`, "success");
      await this.loadWorkOrders();
      await this.loadIncidents();
      await this.loadEngineers();
      if (typeof this.loadComplaints === "function") {
        await this.loadComplaints(true);
      }
      this.switchSection("engineers");
    } catch (err) {
      this.showToast("Failed to dispatch work order", "error");
    }
  }

  // ==========================================
  // Citizen Complaints & Hydraulic Investigation Module
  // ==========================================
  bindComplaintEvents() {
    const refBtn = document.getElementById("refreshComplaintsBtn");
    if (refBtn) refBtn.addEventListener("click", () => this.loadComplaints());

    ["cmpFilterCategory", "cmpFilterStatus", "cmpFilterPriority", "cmpFilterDateFrom", "cmpFilterDateTo"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener("change", () => this.loadComplaints());
    });
    const searchEl = document.getElementById("cmpFilterSearch");
    if (searchEl) searchEl.addEventListener("input", () => this.loadComplaints());

    const invBtn = document.getElementById("runComplaintInvestigationBtn");
    if (invBtn) invBtn.addEventListener("click", () => this.runComplaintHydraulicInvestigation());

    const stBtn = document.getElementById("cmpSaveStatusBtn");
    if (stBtn) stBtn.addEventListener("click", () => this.updateComplaintStatus());

    const notesBtn = document.getElementById("cmpSaveNotesBtn");
    if (notesBtn) notesBtn.addEventListener("click", () => this.saveComplaintNotes());

    const incBtn = document.getElementById("cmpCreateIncidentBtn");
    if (incBtn) incBtn.addEventListener("click", () => this.createIncidentFromComplaint());

    const assignBtn = document.getElementById("cmpAssignEngineerBtn");
    if (assignBtn) assignBtn.addEventListener("click", () => this.assignEngineerFromComplaint());

    const closeBtn = document.getElementById("cmpCloseComplaintBtn");
    if (closeBtn) closeBtn.addEventListener("click", () => this.closeComplaintFromDashboard());
  }

  async loadComplaints(silent = false) {
    if (!this.state.authToken || this.state.currentPortal !== "authority") return;
    try {
      const params = new URLSearchParams();
      const cat = document.getElementById("cmpFilterCategory")?.value;
      const st = document.getElementById("cmpFilterStatus")?.value;
      const prio = document.getElementById("cmpFilterPriority")?.value;
      const dFrom = document.getElementById("cmpFilterDateFrom")?.value;
      const dTo = document.getElementById("cmpFilterDateTo")?.value;
      const q = document.getElementById("cmpFilterSearch")?.value?.trim();

      if (cat && cat !== "All") params.set("category", cat);
      if (st && st !== "All") params.set("status", st);
      if (prio && prio !== "All") params.set("priority", prio);
      if (dFrom) params.set("date_from", dFrom);
      if (dTo) params.set("date_to", dTo);
      if (q) params.set("search", q);

      const res = await fetch(`${this.apiBase}/api/admin/complaints?${params.toString()}`, {
        headers: this.authHeaders(),
      });
      if (res.status === 401) {
        this._handleUnauthorized();
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      this.state.complaintSummary = data.summary || {};
      this.state.complaints = data.complaints || [];
      this.state.complaintClusters = data.clusters || [];

      const s = this.state.complaintSummary;
      const setTxt = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v ?? 0; };
      setTxt("cmpKpiTotal", s.total);
      setTxt("cmpKpiNew", s.new);
      setTxt("cmpKpiHigh", s.high_priority);
      setTxt("cmpKpiInvestigating", s.under_investigation);
      setTxt("cmpKpiAssigned", s.assigned);
      setTxt("cmpKpiResolved", s.resolved);

      const navBadge = document.getElementById("navComplaintsBadge");
      const openCnt = Math.max(0, (s.total || 0) - (s.resolved || 0));
      if (navBadge) {
        navBadge.textContent = openCnt;
        navBadge.style.display = openCnt > 0 ? "inline-block" : "none";
      }

      const alertBar = document.getElementById("complaintsClusterAlertsBar");
      const activeAlerts = (this.state.complaintClusters || []).filter((cl) => cl.common_incident_alert && cl.status === "Active");
      if (alertBar) {
        if (activeAlerts.length) {
          alertBar.style.display = "block";
          alertBar.innerHTML = activeAlerts.map((cl) => `
            <div class="alert-banner mb-2" style="background:#fffbeb; border:1px solid #f59e0b; color:#92400e; padding:10px 14px; border-radius:6px;">
              <span class="alert-icon">⚠️</span>
              <div class="alert-content">
                <strong>Cluster ${this.escapeHtml(cl.cluster_code)} (${this.escapeHtml(cl.priority)} Priority)</strong>
                <p class="mb-0 small">${this.escapeHtml(cl.alert_message || "")}${cl.linked_incident_id ? ` · Linked Incident ID: #${cl.linked_incident_id}` : ""}</p>
              </div>
            </div>
          `).join("");
        } else {
          alertBar.style.display = "none";
        }
      }

      this.renderComplaintsTable(this.state.complaints);

      // Keep top-right Authority notification bell updated even when table filters are active
      const hasTableFilter = Boolean(
        (cat && cat !== "All") || (st && st !== "All") || (prio && prio !== "All") || dFrom || dTo || q
      );
      if (hasTableFilter) {
        try {
          const allRes = await fetch(`${this.apiBase}/api/admin/complaints`, { headers: this.authHeaders() });
          if (allRes.ok) {
            const allData = await allRes.json();
            this.updateAuthorityNotifications(allData.complaints || [], silent);
          } else {
            this.updateAuthorityNotifications(this.state.complaints, silent);
          }
        } catch (errAll) {
          this.updateAuthorityNotifications(this.state.complaints, silent);
        }
      } else {
        this.updateAuthorityNotifications(this.state.complaints, silent);
      }

      if (this.state.networkElements) {
        if (document.getElementById("networkMap")) {
          this.renderNetworkSchematic(this.state.networkElements, "networkMap");
        }
        if (document.getElementById("section-complaints")?.classList.contains("active") && document.getElementById("complaintsGisMap")) {
          this.renderNetworkSchematic(this.state.networkElements, "complaintsGisMap");
        }
      }
    } catch (e) {
      if (!silent) console.warn("Failed to load citizen complaints:", e);
    }
  }

  renderComplaintsTable(complaints) {
    const tbody = document.getElementById("complaintsTableBody");
    const countEl = document.getElementById("cmpListCountLabel");
    if (countEl) countEl.textContent = `${complaints.length} matching complaint(s)`;
    if (!tbody) return;
    if (!complaints.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="text-center text-muted">No citizen complaints match your current filter.</td></tr>';
      return;
    }

    tbody.innerHTML = complaints.map((c) => {
      const pCls = c.priority === "High" ? "badge-critical" : (c.priority === "Medium" ? "badge-warning" : "badge-info");
      const selStyle = Number(this.state.selectedComplaintId) === Number(c.id) ? "background:#eff6ff;" : "";
      return `
        <tr style="${selStyle}">
          <td>
            <strong>${this.escapeHtml(c.complaint_code)}</strong>
            ${c.cluster ? `<div class="small text-amber">Clustered (${c.cluster.complaint_count})</div>` : ""}
          </td>
          <td>
            <strong>${this.escapeHtml(c.category_label || c.category)}</strong>
            <div class="small text-muted">${this.escapeHtml(c.address_text || `${c.latitude.toFixed(4)}, ${c.longitude.toFixed(4)}`)}</div>
          </td>
          <td><span class="badge ${pCls}">${this.escapeHtml(c.priority)} (${c.priority_score})</span></td>
          <td><span class="badge badge-neutral">${this.escapeHtml(c.status)}</span></td>
          <td>${c.affected_households_est || 1} (${this.escapeHtml(c.household_scope)})</td>
          <td><button class="btn btn-sm btn-primary" onclick="app.selectComplaint(${c.id})">Inspect</button></td>
        </tr>
      `;
    }).join("");
  }

  async selectComplaint(complaintId) {
    this.state.selectedComplaintId = complaintId;
    try {
      const res = await fetch(`${this.apiBase}/api/admin/complaints/${complaintId}`, {
        headers: this.authHeaders(),
      });
      if (res.status === 401) {
        this._handleUnauthorized();
        return;
      }
      if (!res.ok) {
        this.showToast("Failed to load complaint details.", "error");
        return;
      }
      const detail = await res.json();
      this.state.selectedComplaintDetail = detail;
      this.renderComplaintDetail(detail);
      this.renderComplaintsTable(this.state.complaints);
      if (this.state.networkElements && document.getElementById("complaintsGisMap")) {
        this.renderNetworkSchematic(this.state.networkElements, "complaintsGisMap");
        const map = this.state.leafletMaps["complaintsGisMap"];
        if (map && detail.latitude !== undefined && detail.longitude !== undefined) {
          map.setView([Number(detail.latitude), Number(detail.longitude)], Math.max(map.getZoom(), 16));
        }
      }
    } catch (e) {
      this.showToast("Error loading complaint detail.", "error");
    }
  }

  renderComplaintDetail(d) {
    const panel = document.getElementById("complaintDetailPanel");
    if (!panel) return;
    panel.style.display = "block";

    document.getElementById("cmpDetailTitle").textContent = `${d.complaint_code} — ${d.category_label || d.category}`;
    document.getElementById("cmpDetailSubtitle").textContent =
      `${d.incident_code ? `Linked Incident: ${d.incident_code} · ` : ""}${d.work_order_code ? `Work Order: ${d.work_order_code} (${d.work_order_status})` : "No Work Order Dispatched"}`;
    document.getElementById("cmpDetailStatusBadge").textContent = d.status;

    const prioBadge = document.getElementById("cmpDetailPriorityBadge");
    prioBadge.textContent = `${d.priority} Priority (${d.priority_score})`;
    prioBadge.className = `badge ${d.priority === "High" ? "badge-critical" : (d.priority === "Medium" ? "badge-warning" : "badge-info")}`;

    document.getElementById("cmpDetailCategory").textContent = d.category_label || d.category;
    document.getElementById("cmpDetailDesc").textContent = d.description;
    document.getElementById("cmpDetailLocation").textContent = `${d.address_text || "Map Pin"} (${Number(d.latitude).toFixed(5)}, ${Number(d.longitude).toFixed(5)})`;
    document.getElementById("cmpDetailTimes").textContent = `Reported: ${d.created_at ? new Date(d.created_at).toLocaleString() : "--"} | Started: ${d.started_at || "Not specified"}`;
    document.getElementById("cmpDetailHouseholds").textContent = `${d.affected_households_est || 1} (${d.household_scope})`;
    document.getElementById("cmpDetailContact").textContent = `${d.contact_name} · ${d.contact_phone || "No phone"} · ${d.contact_email || "No email"}`;

    const photoWrap = document.getElementById("cmpDetailPhotoContainer");
    const photoImg = document.getElementById("cmpDetailPhotoImg");
    if (d.has_photo && d.photo_url && this.state.authToken) {
      photoImg.src = `${this.apiBase}${d.photo_url}?token=${encodeURIComponent(this.state.authToken)}`;
      photoWrap.style.display = "block";
    } else {
      photoWrap.style.display = "none";
    }

    const inv = d.investigation || {};
    const limBanner = document.getElementById("cmpDetailLimitationBanner");
    if (inv.limitation_notice) {
      limBanner.style.display = "flex";
      limBanner.innerHTML = `<span>ℹ️ <strong>Hydraulic Data Limitation:</strong> ${this.escapeHtml(inv.limitation_notice)}</span><span>All candidate components remain Suspected until verified.</span>`;
    } else {
      limBanner.style.display = "none";
    }

    document.getElementById("cmpInvestigationDiagnosticBox").textContent =
      inv.diagnostic_summary || "Click Run Hydraulic Investigation to evaluate topology, sensors, and baseline pressures.";

    const pipesBody = document.getElementById("cmpCandidatePipesBody");
    const cPipes = inv.candidate_pipes || [];
    pipesBody.innerHTML = cPipes.length
      ? cPipes.map((p) => `
        <tr>
          <td><strong>${this.escapeHtml(p.pipe_id)}</strong><div class="small text-muted">${this.escapeHtml(p.start_node)} → ${this.escapeHtml(p.end_node)}</div></td>
          <td>${p.distance_m} m</td>
          <td>${p.in_hydraulic_corridor ? '<span class="badge badge-info">Corridor</span>' : '<span class="badge badge-neutral">Nearby</span>'}</td>
          <td>${p.diameter_mm || "--"}mm · ${p.current_flow_lps ?? p.baseline_flow_lps ?? 0} L/s</td>
          <td style="white-space:nowrap;">
            <button class="btn btn-sm btn-outline" style="padding:2px 6px;font-size:11px;" onclick="app.inspectPipeInBurst('${this.escapeHtml(p.pipe_id)}')" title="Open in Burst Detection">Burst</button>
            <button class="btn btn-sm btn-outline" style="padding:2px 6px;font-size:11px;" onclick="app.evaluatePipeInDecision('${this.escapeHtml(p.pipe_id)}')" title="Evaluate in Decision Arena">Arena</button>
          </td>
        </tr>
      `).join("")
      : '<tr><td colspan="5" class="text-center text-muted">Load an active .inp model to identify candidate pipes.</td></tr>';

    const jStr = (inv.candidate_junctions || []).slice(0, 4).map((j) => `${j.node_id} (${j.distance_m}m, Base ${j.baseline_pressure_m ?? "--"}m)`).join(", ") || "None";
    const vStr = (inv.relevant_valves || []).slice(0, 4).map((v) => `${v.valve_id} (${v.start_node}->${v.end_node}, ${v.status})`).join(", ") || "No explicit [VALVES] nearby";
    const fStr = (inv.nearby_facilities || []).slice(0, 4).map((f) => `${f.name} [${f.connected_junction}]`).join(", ") || "None within 750m";
    document.getElementById("cmpCandidateNodesValves").innerHTML =
      `<div><strong>Junctions:</strong> ${this.escapeHtml(jStr)}</div>` +
      `<div><strong>Valves:</strong> ${this.escapeHtml(vStr)}</div>` +
      `<div><strong>Critical Facilities:</strong> ${this.escapeHtml(fStr)}</div>`;

    const svb = inv.sensor_vs_baseline || [];
    document.getElementById("cmpSensorBaselineBox").innerHTML = svb.length
      ? svb.map((s) => `<div>• <strong>${this.escapeHtml(s.node_id)}</strong>: Observed ${s.observed_value}${s.unit} vs Baseline ${s.baseline_pressure_m}m (Δ ${s.deviation_m}m) [${this.escapeHtml(s.source)}]</div>`).join("")
      : "No live/CSV sensor readings at candidate nodes (relying on EPANET baseline model only).";

    document.getElementById("cmpUpdateStatusSelect").value = d.status || "New";
    document.getElementById("cmpOperatorNotesInput").value = d.operator_notes || "";
    document.getElementById("cmpResolutionSummaryInput").value = d.resolution_summary || "";

    const pipeSel = document.getElementById("cmpCandidatePipeSelect");
    if (pipeSel) {
      pipeSel.innerHTML = cPipes.length
        ? cPipes.map((p) => `<option value="${this.escapeHtml(p.pipe_id)}">Candidate Pipe ${this.escapeHtml(p.pipe_id)} (${p.distance_m}m)</option>`).join("")
        : '<option value="UNASSIGNED">No Pipe Selected</option>';
    }

    const engSel = document.getElementById("cmpAssignEngineerSelect");
    if (engSel && this.state.engineers.length) {
      engSel.innerHTML = this.state.engineers.map((e) => `<option value="${e.id}">${this.escapeHtml(e.name)} (${this.escapeHtml(e.specialty)})</option>`).join("");
      if (d.assigned_engineer_id) engSel.value = d.assigned_engineer_id;
    }

    document.getElementById("cmpDetailTimelineBox").innerHTML =
      `<strong>Audit Timeline &amp; Notifications:</strong>` +
      (d.timeline || []).map((t) => `<div>[${t.created_at ? new Date(t.created_at).toLocaleString() : ""}] <strong>${this.escapeHtml(t.actor || "System")}</strong> (${this.escapeHtml(t.new_status || t.event_type)}): ${this.escapeHtml(t.note || "")}</div>`).join("");
  }

  async runComplaintHydraulicInvestigation() {
    if (!this.state.selectedComplaintId) return;
    try {
      const res = await fetch(`${this.apiBase}/api/admin/complaints/${this.state.selectedComplaintId}/investigate`, {
        method: "POST",
        headers: this.authHeaders(),
      });
      if (!res.ok) throw new Error("Hydraulic investigation failed");
      const updated = await res.json();
      this.state.selectedComplaintDetail = updated;
      this.renderComplaintDetail(updated);
      await this.loadComplaints(true);
      this.showToast(`Hydraulic investigation completed for ${updated.complaint_code}.`, "success");
    } catch (e) {
      this.showToast(e.message, "error");
    }
  }

  async updateComplaintStatus() {
    if (!this.state.selectedComplaintId) return;
    const status = document.getElementById("cmpUpdateStatusSelect").value;
    const findings = document.getElementById("cmpOperatorNotesInput").value.trim();
    try {
      const res = await fetch(`${this.apiBase}/api/admin/complaints/${this.state.selectedComplaintId}/status`, {
        method: "PATCH",
        headers: this.authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ status, operator_findings: findings || null }),
      });
      if (!res.ok) throw new Error("Failed to update status");
      const updated = await res.json();
      this.state.selectedComplaintDetail = updated;
      this.renderComplaintDetail(updated);
      await this.loadComplaints(true);
      this.showToast(`Complaint status updated to ${status}.`, "success");
    } catch (e) {
      this.showToast(e.message, "error");
    }
  }

  async saveComplaintNotes() {
    if (!this.state.selectedComplaintId) return;
    const note = document.getElementById("cmpOperatorNotesInput").value.trim();
    if (!note) return;
    try {
      const res = await fetch(`${this.apiBase}/api/admin/complaints/${this.state.selectedComplaintId}/notes`, {
        method: "POST",
        headers: this.authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ note, operator_findings: note }),
      });
      if (!res.ok) throw new Error("Failed to save notes");
      const updated = await res.json();
      this.state.selectedComplaintDetail = updated;
      this.renderComplaintDetail(updated);
      this.showToast("Operator findings saved.", "success");
    } catch (e) {
      this.showToast(e.message, "error");
    }
  }

  async createIncidentFromComplaint() {
    if (!this.state.selectedComplaintId) return;
    const pipe = document.getElementById("cmpCandidatePipeSelect")?.value || null;
    try {
      const res = await fetch(`${this.apiBase}/api/admin/complaints/${this.state.selectedComplaintId}/create-incident`, {
        method: "POST",
        headers: this.authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ suspected_pipe: pipe }),
      });
      if (!res.ok) throw new Error("Incident creation failed");
      const data = await res.json();
      this.state.selectedComplaintDetail = data.complaint;
      this.renderComplaintDetail(data.complaint);
      await this.loadComplaints(true);
      await this.loadIncidents(true);
      this.showToast(data.created ? `Created Incident ${data.incident_code}!` : `Linked to existing cluster Incident ${data.incident_code}.`, "success");
    } catch (e) {
      this.showToast(e.message, "error");
    }
  }

  async assignEngineerFromComplaint() {
    if (!this.state.selectedComplaintId) return;
    const engineerId = Number(document.getElementById("cmpAssignEngineerSelect")?.value || 1);
    const pipe = document.getElementById("cmpCandidatePipeSelect")?.value || null;
    const instructions = document.getElementById("cmpWorkOrderInstructions")?.value?.trim() || null;
    try {
      const res = await fetch(`${this.apiBase}/api/admin/complaints/${this.state.selectedComplaintId}/assign`, {
        method: "POST",
        headers: this.authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          engineer_id: engineerId,
          suspected_pipe: pipe,
          investigation_instructions: instructions,
        }),
      });
      if (!res.ok) throw new Error("Failed to assign engineer");
      const data = await res.json();
      this.state.selectedComplaintDetail = data.complaint;
      this.renderComplaintDetail(data.complaint);
      await this.loadComplaints(true);
      await this.loadWorkOrders(true);
      await this.loadIncidents(true);
      this.showToast(`Work Order ${data.work_order.order_code} assigned to ${data.work_order.engineer_name}.`, "success");
    } catch (e) {
      this.showToast(e.message, "error");
    }
  }

  async closeComplaintFromDashboard() {
    if (!this.state.selectedComplaintId) return;
    const summary = document.getElementById("cmpResolutionSummaryInput").value.trim() || "Verified resolved and supply restored.";
    const findings = document.getElementById("cmpOperatorNotesInput").value.trim() || null;
    const verifyRecovery = Boolean(document.getElementById("cmpVerifyRecoveryChk")?.checked);
    try {
      const res = await fetch(`${this.apiBase}/api/admin/complaints/${this.state.selectedComplaintId}/close`, {
        method: "POST",
        headers: this.authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          resolution_summary: summary,
          operator_findings: findings,
          verify_recovery: verifyRecovery,
        }),
      });
      if (!res.ok) throw new Error("Failed to close complaint");
      const data = await res.json();
      this.state.selectedComplaintDetail = data.complaint;
      this.renderComplaintDetail(data.complaint);
      await this.loadComplaints(true);
      this.showToast(`Complaint ${data.complaint.complaint_code} closed after verification.`, "success");
    } catch (e) {
      this.showToast(e.message, "error");
    }
  }

  inspectPipeInBurst(pipeId) {
    this.state.investigatingComplaintId = this.state.selectedComplaintId || null;
    this.state.investigatingComplaintCode =
      (this.state.selectedComplaintDetail && this.state.selectedComplaintDetail.complaint_code) || null;
    this.state.activeScenarioPipe = pipeId;
    const sel = document.getElementById("burstPipeSelect");
    if (sel) sel.value = pipeId;
    const decSel = document.getElementById("decisionPipeSelect");
    if (decSel) decSel.value = pipeId;
    this.switchSection("burst");
    const cmpNote = this.state.investigatingComplaintCode ? ` Linked to ${this.state.investigatingComplaintCode}.` : "";
    this.showToast(`Selected candidate Pipe ${pipeId} in Burst Detection (click 'Inject Simulated Burst' only if confirmed for simulation).${cmpNote}`, "info");
  }

  evaluatePipeInDecision(pipeId) {
    this.state.investigatingComplaintId = this.state.selectedComplaintId || null;
    this.state.investigatingComplaintCode =
      (this.state.selectedComplaintDetail && this.state.selectedComplaintDetail.complaint_code) || null;
    const decSel = document.getElementById("decisionPipeSelect");
    if (decSel) decSel.value = pipeId;
    this.state.activeScenarioPipe = pipeId;
    const targetBadge = document.getElementById("decisionTargetPipe");
    if (targetBadge) targetBadge.textContent = `Pipe ${pipeId}`;
    this.switchSection("decision");
    const cmpNote = this.state.investigatingComplaintCode ? ` Linked to ${this.state.investigatingComplaintCode}.` : "";
    this.showToast(`Loaded candidate Pipe ${pipeId} into Decision Arena for isolation analysis.${cmpNote}`, "info");
  }

  // ==========================================
  // Engineers & Work Orders
  // ==========================================
  bindEngineerEvents() {
    const verifBtn = document.getElementById("runVerificationBtn");
    if (verifBtn) {
      verifBtn.addEventListener("click", async () => {
        const wo = this.state.workOrders[0];
        const incidentId = wo ? wo.incident_id : 1;
        try {
          const res = await fetch(`${this.apiBase}/api/recovery/verify`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ incident_id: incidentId }),
          });
          const data = await res.json();
          document.getElementById("verificationStatusBadge").textContent = "Status: Recovery Successful";
          document.getElementById("verificationStatusBadge").className = "badge badge-success ml-2";
          document.getElementById("verificationDetails").textContent = `Hydraulic simulation verified ${data.pressure_recovery_pct}% pressure restoration. All critical facilities protected under normal operational tolerances.`;
          await this.loadNetworkElements();
          await this.loadIncidents();
          if (typeof this.loadComplaints === "function") {
            await this.loadComplaints(true);
          }
          this.showToast("Post-repair recovery verification passed!", "success");
        } catch (err) {
          this.showToast("Verification failed", "error");
        }
      });
    }

    // Register New Engineer ID Modal
    const openModalBtn = document.getElementById("openAddEngineerModalBtn");
    const modalBackdrop = document.getElementById("addEngineerModal");
    const closeModalBtn = document.getElementById("closeAddEngineerModalBtn");
    const cancelModalBtn = document.getElementById("cancelAddEngineerBtn");
    const addEngForm = document.getElementById("addEngineerForm");

    if (openModalBtn && modalBackdrop) {
      openModalBtn.addEventListener("click", () => {
        modalBackdrop.style.display = "flex";
      });
    }

    const closeModal = () => {
      if (modalBackdrop) modalBackdrop.style.display = "none";
      if (addEngForm) addEngForm.reset();
    };

    if (closeModalBtn) closeModalBtn.addEventListener("click", closeModal);
    if (cancelModalBtn) cancelModalBtn.addEventListener("click", closeModal);

    if (addEngForm) {
      addEngForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        const name = document.getElementById("newEngName").value.trim();
        const specialty = document.getElementById("newEngSpecialty").value;
        const email = document.getElementById("newEngEmail").value.trim();
        const phone = document.getElementById("newEngPhone").value.trim();

        if (!name) {
          this.showToast("Please enter engineer full name.", "error");
          return;
        }

        try {
          const res = await fetch(`${this.apiBase}/api/engineers`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name, specialty, email, phone }),
          });

          if (res.ok) {
            const newEng = await res.json();
            this.showToast(`Engineer ${newEng.name} (ID: ${newEng.id}) registered successfully!`, "success");
            closeModal();
            await this.loadEngineers();
          } else {
            const err = await res.json();
            this.showToast(err.detail || "Failed to register engineer", "error");
          }
        } catch (err) {
          this.showToast("Network error registering engineer", "error");
        }
      });
    }
  }

  async loadEngineers(silent = false) {
    try {
      const res = await fetch(`${this.apiBase}/api/engineers`);
      if (res.ok) {
        this.state.engineers = await res.json();
        const list = document.getElementById("engineerList");
        if (list) {
          list.innerHTML = this.state.engineers.map((e) => `
            <li class="engineer-item">
              <div>
                <strong>${this.escapeHtml(e.name)}</strong> <small class="text-muted">(ID: ${e.id})</small><br>
                <small class="text-muted">${this.escapeHtml(e.specialty)}</small>
              </div>
              <span class="badge ${e.status === 'Available' ? 'badge-success' : 'badge-warning'}">${e.status}</span>
            </li>
          `).join("");
        }

        // Dynamically populate engineer login select
        const loginSelect = document.getElementById("engineerSelectLogin");
        if (loginSelect && this.state.engineers.length) {
          const currentVal = loginSelect.value;
          loginSelect.innerHTML = this.state.engineers.map(e => `
            <option value="${e.id}">${e.name} (ID: ${e.id}) — ${e.specialty}</option>
          `).join("");
          if (currentVal && this.state.engineers.some(e => String(e.id) === String(currentVal))) {
            loginSelect.value = currentVal;
          }
        }
      }
    } catch (e) {
      if (!silent) console.warn("Failed to load engineers:", e);
    }
  }

  async loadWorkOrders(silent = false) {
    try {
      const res = await fetch(`${this.apiBase}/api/work-orders`);
      if (res.ok) {
        const freshOrders = await res.json();
        const freshJson = JSON.stringify(freshOrders.map(o => ({ id: o.id, s: o.status, n: o.notes })));
        if (this._lastWorkOrdersJson === freshJson) {
          return; // No changes, preserve DOM
        }
        this._lastWorkOrdersJson = freshJson;
        this.state.workOrders = freshOrders;

        const tbody = document.getElementById("workOrdersTableBody");
        if (!tbody) return;
        if (!this.state.workOrders.length) {
          tbody.innerHTML = '<tr><td colspan="7" class="text-center text-muted">No active work orders.</td></tr>';
          return;
        }

        tbody.innerHTML = this.state.workOrders.map((wo) => `
          <tr>
            <td><strong>${wo.order_code}</strong></td>
            <td><span class="badge badge-neutral">INC-${wo.incident_id}</span></td>
            <td>
              <strong>${this.escapeHtml(wo.engineer_name || "Assigned Crew")}</strong>
              <small class="text-muted" style="display:block;font-size:11px;">ID: ${wo.engineer_id || '--'}</small>
            </td>
            <td><strong>Pipe ${this.escapeHtml(String(wo.suspected_pipe))}</strong></td>
            <td>
              <span class="live-status-pill badge ${this.getWorkOrderStatusBadgeClass(wo.status)}">
                ${this.getStatusIcon(wo.status)} ${wo.status}
              </span>
            </td>
            <td>
              <div class="eng-progress-note">
                ${wo.notes ? this.escapeHtml(wo.notes) : '<span class="text-muted" style="font-style:italic;">Awaiting crew status update...</span>'}
              </div>
            </td>
            <td>
              ${wo.status !== "Completed" && wo.status !== "Resolved" && wo.status !== "Verified and Closed"
                ? `<button class="btn btn-sm btn-outline" onclick="app.updateWorkOrderStatus(${wo.id}, 'Completed')">Mark Completed</button>`
                : `<span class="text-green" style="font-weight:600;font-size:12px;">✅ Repaired</span>`
              }
            </td>
          </tr>
        `).join("");
      }
    } catch (e) {
      if (!silent) console.warn("Failed to load work orders:", e);
    }
  }

  async updateWorkOrderStatus(woId, newStatus) {
    try {
      await fetch(`${this.apiBase}/api/work-orders/${woId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: newStatus }),
      });
      this.showToast(`Work order marked as ${newStatus}!`, "success");
      await this.loadWorkOrders();
      await this.loadIncidents();
      await this.loadEngineers();
    } catch (err) {
      this.showToast("Failed to update status", "error");
    }
  }

  startRuntimeLiveSync() {
    if (this._syncInterval) clearInterval(this._syncInterval);
    this._syncInterval = setInterval(async () => {
      try {
        if (this.state.currentPortal === "authority") {
          await this.loadWorkOrders(true);
          await this.loadIncidents(true);
          await this.loadComplaints(true);
          await this.loadEngineers(true);
        } else if (this.state.currentPortal === "engineer") {
          await this.loadEngineerPortalData(true);
        }
      } catch (e) {
        // Silent catch for polling
      }
    }, 2500);
  }

  getStatusIcon(status) {
    switch (status) {
      case "Assigned":
      case "Pending":
        return "📋";
      case "Accepted":
      case "En Route":
        return "🏃";
      case "On Site":
        return "📍";
      case "Repair In Progress":
      case "In Progress":
        return "🔧";
      case "Completed":
      case "Resolved":
      case "Verified and Closed":
        return "✅";
      default:
        return "⚡";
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

  // ==========================================
  // Field Engineer Response Hub Controller
  // ==========================================
  async loadEngineerPortalData(silent = false) {
    if (!this.state.currentUser || this.state.currentPortal !== "engineer") return;
    try {
      const res = await fetch(`${this.apiBase}/api/engineers/${this.state.currentUser.id}/work-orders`);
      if (res.ok) {
        this.state.engineerWorkOrders = await res.json();
        this.updateEngineerKpis(this.state.engineerWorkOrders);
        this.renderEngineerOrders(this.state.engineerWorkOrders, this.state.engineerFilter);
        this.updateEngineerNotifications(this.state.engineerWorkOrders, Boolean(silent));
      }
    } catch (err) {
      if (!silent) console.warn("Failed to load engineer work orders:", err);
    }
  }

  updateEngineerKpis(orders) {
    const total = orders.length;
    const pending = orders.filter(w => w.status === "Assigned" || w.status === "Pending").length;
    const inProgress = orders.filter(w => ["Accepted", "En Route", "On Site", "Repair In Progress", "In Progress"].includes(w.status)).length;
    const completed = orders.filter(w => ["Completed", "Verified and Closed", "Resolved"].includes(w.status)).length;

    const elTotal = document.getElementById("engKpiTotal");
    const elPending = document.getElementById("engKpiPending");
    const elInProgress = document.getElementById("engKpiInProgress");
    const elCompleted = document.getElementById("engKpiCompleted");

    if (elTotal) elTotal.textContent = total;
    if (elPending) elPending.textContent = pending;
    if (elInProgress) elInProgress.textContent = inProgress;
    if (elCompleted) elCompleted.textContent = completed;

    const fAll = document.getElementById("engFilterAllCount");
    const fPending = document.getElementById("engFilterPendingCount");
    const fActive = document.getElementById("engFilterActiveCount");
    const fCompleted = document.getElementById("engFilterCompletedCount");

    if (fAll) fAll.textContent = total;
    if (fPending) fPending.textContent = pending;
    if (fActive) fActive.textContent = inProgress;
    if (fCompleted) fCompleted.textContent = completed;
  }

  getStepIndex(status) {
    switch (status) {
      case "Assigned":
      case "Pending":
        return 0;
      case "Accepted":
      case "En Route":
        return 1;
      case "On Site":
        return 2;
      case "Repair In Progress":
      case "In Progress":
        return 3;
      case "Completed":
      case "Verified and Closed":
      case "Resolved":
        return 4;
      default:
        return 0;
    }
  }

  getWorkOrderStatusBadgeClass(status) {
    switch (status) {
      case "Assigned":
      case "Pending":
        return "badge-warning";
      case "Accepted":
      case "En Route":
        return "badge-info";
      case "On Site":
      case "Repair In Progress":
        return "badge-primary";
      case "Completed":
      case "Resolved":
      case "Verified and Closed":
        return "badge-success";
      default:
        return "badge-neutral";
    }
  }

  renderEngineerOrders(orders, filter = "all") {
    const container = document.getElementById("engineerWorkOrdersContainer");
    if (!container) return;

    let filtered = orders;
    if (filter === "pending") {
      filtered = orders.filter(w => w.status === "Assigned" || w.status === "Pending");
    } else if (filter === "active") {
      filtered = orders.filter(w => ["Accepted", "En Route", "On Site", "Repair In Progress", "In Progress"].includes(w.status));
    } else if (filter === "completed") {
      filtered = orders.filter(w => ["Completed", "Verified and Closed", "Resolved"].includes(w.status));
    }

    if (!filtered || filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-state" style="padding:48px; text-align:center; background:#fff; border-radius:8px; border:1px solid #e2e8f0;">
          <div style="font-size:36px; margin-bottom:12px;">📋</div>
          <h3 style="font-size:16px; margin:0 0 6px 0; color:var(--text-main);">No Work Orders in This View</h3>
          <p style="font-size:13px; color:var(--text-muted); margin:0;">
            ${filter === 'all' 
              ? 'You currently have no emergency pipeline work orders assigned from Municipal Central Command.' 
              : `No work orders currently match the "${filter}" status filter.`}
          </p>
        </div>
      `;
      return;
    }

    const stepsDef = [
      { id: 0, label: "1. Dispatched" },
      { id: 1, label: "2. Accepted" },
      { id: 2, label: "3. On Site" },
      { id: 3, label: "4. Repairing" },
      { id: 4, label: "5. Solved" },
    ];

    container.innerHTML = filtered.map((wo) => {
      const currentStepIdx = this.getStepIndex(wo.status);

      const stepperHtml = stepsDef.map((s, idx) => {
        let nodeClass = "step-node";
        let checkIcon = idx + 1;
        if (idx < currentStepIdx) {
          nodeClass += " completed";
          checkIcon = "✓";
        } else if (idx === currentStepIdx) {
          nodeClass += " current";
        }
        return `
          <div class="${nodeClass}">
            <div class="step-circle">${checkIcon}</div>
            <span>${s.label}</span>
          </div>
        `;
      }).join("");

      // Dynamic action buttons according to the current operational stage
      let actionButtons = "";
      if (wo.status === "Assigned" || wo.status === "Pending") {
        actionButtons = `
          <button class="btn btn-primary" onclick="app.advanceEngineerOrderWithDefault(${wo.id}, 'Accepted', 'Task received & accepted. Field engineer en route to Pipe ${wo.suspected_pipe}.')">
            ✅ Accept Emergency Incident
          </button>
        `;
      } else if (wo.status === "Accepted" || wo.status === "En Route") {
        actionButtons = `
          <button class="btn btn-primary" style="background:#0284c7; border-color:#0284c7;" onclick="app.advanceEngineerOrderWithDefault(${wo.id}, 'Work in Progress', 'Arrived on site at Pipe ${wo.suspected_pipe}. Commencing physical acoustic & visual inspection.')">
            📍 Mark Reached Location (Work in Progress)
          </button>
        `;
      } else if (wo.status === "On Site" || wo.status === "Work in Progress" || wo.status === "Repair In Progress" || wo.status === "In Progress") {
        actionButtons = `
          <button class="btn btn-primary" style="background:#059669; border-color:#059669;" onclick="app.submitEngineerOutcome(${wo.id}, '${wo.suspected_pipe}', 'Awaiting Verification')">
            📋 Submit Inspection &amp; Mark Awaiting Verification
          </button>
          <button class="btn btn-outline" style="margin-left:6px;" onclick="app.submitEngineerOutcome(${wo.id}, '${wo.suspected_pipe}', 'Resolved')">
            🎉 Mark Resolved
          </button>
        `;
      } else if (wo.status === "Awaiting Verification" || wo.status === "Completed") {
        actionButtons = `
          <button class="btn btn-primary" style="background:#059669; border-color:#059669;" onclick="app.submitEngineerOutcome(${wo.id}, '${wo.suspected_pipe}', 'Resolved')">
            ✅ Confirm Resolved
          </button>
        `;
      } else {
        actionButtons = `
          <span style="color:#059669; font-weight:700; font-size:13px; display:flex; align-items:center; gap:6px;">
            <span>✓</span> Problem Resolved & Verified by Central Command
          </span>
        `;
      }

      return `
        <div class="engineer-order-card" id="engOrderCard_${wo.id}">
          <div class="engineer-order-header">
            <div>
              <span class="order-code-badge">${wo.order_code}</span>
              <span class="badge ${wo.priority === 'Critical' || wo.priority === 'High' ? 'badge-critical' : 'badge-warning'}" style="margin-left:8px;">${wo.priority} Priority</span>
              <span class="badge badge-neutral" style="margin-left:6px;">Linked Incident: INC-${wo.incident_id}</span>
              ${wo.complaint_code ? `<span class="badge badge-info" style="margin-left:6px;">Complaint: ${this.escapeHtml(wo.complaint_code)}</span>` : ""}
            </div>
            <div>
              <span class="badge ${this.getWorkOrderStatusBadgeClass(wo.status)}" style="font-size:12px; padding:6px 12px;">
                ${wo.status}
              </span>
            </div>
          </div>

          <!-- Real-Time Progress Stepper -->
          <div class="stepper-progress">
            ${stepperHtml}
          </div>

          <div class="order-intel-grid">
            <div>
              <span class="text-muted" style="display:block; margin-bottom:2px;">Target / Suspected Pipeline</span>
              <strong>Pipe ${this.escapeHtml(wo.suspected_pipe)}</strong>
              ${wo.location_desc ? `<small class="text-muted" style="display:block;">📍 ${this.escapeHtml(wo.location_desc)}</small>` : ""}
            </div>
            <div>
              <span class="text-muted" style="display:block; margin-bottom:2px;">Assigned Field Engineer</span>
              <strong>${this.escapeHtml(wo.engineer_name || (this.state.currentUser ? this.state.currentUser.name : 'Engineer'))}</strong>
            </div>
            <div>
              <span class="text-muted" style="display:block; margin-bottom:2px;">Dispatched / Evidence</span>
              <span>${wo.created_at ? new Date(wo.created_at).toLocaleTimeString() : 'Recent'} (${wo.evidence_count || 0} photo(s))</span>
            </div>
            <div>
              <span class="text-muted" style="display:block; margin-bottom:2px;">Resolution Status</span>
              <strong style="color: ${wo.status === 'Completed' || wo.status === 'Resolved' ? '#059669' : '#0284c7'}">${this.escapeHtml(wo.status)}</strong>
            </div>
          </div>

          <div style="background:#f1f5f9; padding:10px 14px; border-radius:6px; margin-bottom:10px; font-size:12.5px; color:#334155;">
            ${wo.investigation_instructions ? `<div><strong>Investigation Instructions:</strong> ${this.escapeHtml(wo.investigation_instructions)}</div>` : ""}
            ${wo.suspected_components && (wo.suspected_components.top_pipes || []).length ? `<div style="margin-top:4px;"><strong>Suspected Components:</strong> Pipes ${this.escapeHtml((wo.suspected_components.top_pipes || []).join(", "))} · Junctions ${this.escapeHtml((wo.suspected_components.top_junctions || []).join(", "))} · Valves ${this.escapeHtml((wo.suspected_components.top_valves || []).join(", ") || "None")}</div>` : ""}
            <div style="margin-top:4px;"><strong>Latest Update:</strong> ${this.escapeHtml(wo.notes || 'Emergency burst investigation requested by Central Operations.')}</div>
            ${wo.inspection_outcome ? `<div style="margin-top:4px;"><strong>Inspection Outcome:</strong> ${this.escapeHtml(wo.inspection_outcome)}</div>` : ""}
            ${wo.repair_action ? `<div style="margin-top:4px;"><strong>Repair Action:</strong> ${this.escapeHtml(wo.repair_action)}</div>` : ""}
          </div>

          <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:12px;">
            <input type="text" id="engOutcomeInput_${wo.id}" class="form-control form-control-sm" style="flex:1; min-width:180px;" placeholder="Inspection outcome..." value="${this.escapeHtml(wo.inspection_outcome || '')}">
            <input type="text" id="engRepairInput_${wo.id}" class="form-control form-control-sm" style="flex:1; min-width:180px;" placeholder="Repair action taken..." value="${this.escapeHtml(wo.repair_action || '')}">
            <label class="btn btn-sm btn-outline file-btn-label" style="margin:0;">
              📷 Upload Photo <input type="file" accept=".jpg,.jpeg,.png,.webp" style="display:none;" onchange="app.uploadWorkOrderEvidence(${wo.id}, this)">
            </label>
          </div>

          <div class="order-actions-bar">
            <div>
              <small class="text-muted" style="display:flex; align-items:center; gap:6px;">
                <span class="live-sync-pulse"></span> Runtime synchronization with Municipal Central Command active.
              </small>
            </div>
            <div>
              ${actionButtons}
            </div>
          </div>
        </div>
      `;
    }).join("");
  }

  async uploadWorkOrderEvidence(woId, inputEl) {
    const file = inputEl.files && inputEl.files[0];
    if (!file) return;
    const fd = new FormData();
    fd.append("photo_type", "repair");
    fd.append("caption", "Field engineer inspection/repair photo");
    fd.append("file", file);
    try {
      const res = await fetch(`${this.apiBase}/api/work-orders/${woId}/evidence`, {
        method: "POST",
        body: fd,
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        throw new Error(e.detail || "Photo upload failed");
      }
      this.showToast("Repair evidence photo uploaded!", "success");
      await this.loadEngineerPortalData();
    } catch (err) {
      this.showToast(err.message, "error");
    }
  }

  async submitEngineerOutcome(woId, pipeId, nextStatus) {
    const outcome = document.getElementById(`engOutcomeInput_${woId}`)?.value?.trim() || "";
    const action = document.getElementById(`engRepairInput_${woId}`)?.value?.trim() || "";
    const timeStr = new Date().toLocaleTimeString();
    const notes = `[${timeStr}] ${outcome || 'Inspection completed'} | ${action || `Work order ${nextStatus} for Pipe ${pipeId}`}`;
    await this.advanceEngineerOrder(woId, nextStatus, notes, outcome || null, action || null);
  }

  async advanceEngineerOrderWithDefault(woId, nextStatus, defaultNote) {
    const timeStr = new Date().toLocaleTimeString();
    const finalNote = `[${timeStr}] ${defaultNote}`;
    await this.advanceEngineerOrder(woId, nextStatus, finalNote);
  }

  async advanceEngineerOrder(woId, nextStatus, notes = null, inspectionOutcome = null, repairAction = null) {
    try {
      const body = { status: nextStatus };
      if (notes) body.notes = notes;
      if (inspectionOutcome) body.inspection_outcome = inspectionOutcome;
      if (repairAction) body.repair_action = repairAction;

      const res = await fetch(`${this.apiBase}/api/work-orders/${woId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (res.ok) {
        this.showToast(`Status updated to "${nextStatus}"! Headquarters notified.`, "success");
        await this.loadEngineerPortalData();
        // Also sync background Central Command state in parallel
        this.loadWorkOrders();
        this.loadIncidents();
        this.loadEngineers();
      } else {
        const err = await res.json();
        this.showToast(err.detail || "Failed to update status", "error");
      }
    } catch (err) {
      this.showToast("Network error updating work order status.", "error");
    }
  }

  promptCompleteEngineerOrder(woId, pipeId = "") {
    const timeStr = new Date().toLocaleTimeString();
    const defaultResolution = `[${timeStr}] Pipe repair completed for Pipe ${pipeId}. Clamp & sleeve secured, isolation restored, pressure normalized.`;
    const notes = prompt(
      "Enter repair resolution notes to transmit to Central Command:",
      defaultResolution
    );
    if (notes === null) return; // User cancelled
    this.advanceEngineerOrder(woId, "Completed", notes);
  }

  // ==========================================
  // Top-Right Notification Bell Controllers
  // ==========================================
  bindNotificationEvents() {
    const authBell = document.getElementById("authNotifBellBtn");
    const authDrop = document.getElementById("authNotifDropdown");
    const authWrap = document.getElementById("authNotifWrapper");
    const authMark = document.getElementById("authNotifMarkSeenBtn");
    const authViewAll = document.getElementById("authNotifViewAllBtn");

    if (authBell && authDrop) {
      authBell.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = authDrop.style.display === "block";
        authDrop.style.display = isOpen ? "none" : "block";
        if (!isOpen) this.loadComplaints(true);
      });
    }
    if (authMark) {
      authMark.addEventListener("click", (e) => {
        e.stopPropagation();
        const allIds = (this.state.authNotifComplaints || []).map((c) => Number(c.id));
        this.markAuthorityNotificationsSeen(allIds);
      });
    }
    if (authViewAll && authDrop) {
      authViewAll.addEventListener("click", () => {
        authDrop.style.display = "none";
        this.switchSection("complaints");
      });
    }

    const engBell = document.getElementById("engNotifBellBtn");
    const engDrop = document.getElementById("engNotifDropdown");
    const engWrap = document.getElementById("engNotifWrapper");
    const engMark = document.getElementById("engNotifMarkSeenBtn");

    if (engBell && engDrop) {
      engBell.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = engDrop.style.display === "block";
        engDrop.style.display = isOpen ? "none" : "block";
        if (!isOpen) this.loadEngineerPortalData(true);
      });
    }
    if (engMark) {
      engMark.addEventListener("click", (e) => {
        e.stopPropagation();
        const allIds = (this.state.engineerWorkOrders || []).map((w) => Number(w.id));
        this.markEngineerNotificationsSeen(allIds);
      });
    }

    document.addEventListener("click", (e) => {
      if (authDrop && authWrap && !authWrap.contains(e.target)) {
        authDrop.style.display = "none";
      }
      if (engDrop && engWrap && !engWrap.contains(e.target)) {
        engDrop.style.display = "none";
      }
    });
  }

  markAuthorityNotificationsSeen(ids) {
    (ids || []).forEach((id) => this.state.authNotifSeenIds.add(Number(id)));
    sessionStorage.setItem(
      "aquapilot_auth_seen_cmps",
      JSON.stringify(Array.from(this.state.authNotifSeenIds))
    );
    this.updateAuthorityNotifications(this.state.authNotifComplaints || [], true);
  }

  updateAuthorityNotifications(complaints, silent = false) {
    const list = Array.isArray(complaints) ? complaints : [];
    this.state.authNotifComplaints = list;

    const newArrivals = [];
    if (this.state.authNotifInitialized) {
      list.forEach((c) => {
        if (!this.state.authNotifKnownIds.has(Number(c.id))) {
          newArrivals.push(c);
        }
      });
    }
    list.forEach((c) => this.state.authNotifKnownIds.add(Number(c.id)));
    this.state.authNotifInitialized = true;

    if (newArrivals.length > 0 && silent) {
      const latest = newArrivals[0];
      this.showToast(
        `🔔 New citizen complaint filed: ${latest.complaint_code} (${latest.category_label || latest.category})`,
        latest.priority === "High" ? "warning" : "info"
      );
    }

    const sorted = [...list].sort((a, b) => Number(b.id) - Number(a.id));
    const isUnread = (c) => !this.state.authNotifSeenIds.has(Number(c.id)) && c.status !== "Closed" && c.status !== "Resolved";
    const unreadCount = sorted.filter(isUnread).length;

    const badge = document.getElementById("authNotifBadge");
    const bellBtn = document.getElementById("authNotifBellBtn");
    if (badge) {
      badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
      badge.style.display = unreadCount > 0 ? "inline-block" : "none";
    }
    if (bellBtn) {
      bellBtn.classList.toggle("has-unread", unreadCount > 0);
    }

    const listEl = document.getElementById("authNotifList");
    if (!listEl) return;
    if (!sorted.length) {
      listEl.innerHTML = '<div class="notif-empty">No citizen complaints recorded yet.</div>';
      return;
    }

    listEl.innerHTML = sorted.slice(0, 20).map((c) => {
      const unread = isUnread(c);
      const prioCls = c.priority === "High" ? "badge-critical" : (c.priority === "Medium" ? "badge-warning" : "badge-info");
      const timeTxt = c.created_at ? new Date(c.created_at).toLocaleString() : "";
      return `
        <div class="notif-item ${unread ? "unread" : ""}" data-cmp-id="${c.id}">
          <div class="notif-item-top">
            <strong>${unread ? "🔴 " : ""}${this.escapeHtml(c.complaint_code)}</strong>
            <span class="badge ${prioCls}" style="font-size:10px;">${this.escapeHtml(c.priority)}</span>
          </div>
          <div>${this.escapeHtml(c.category_label || c.category)}</div>
          <div class="notif-item-meta">📍 ${this.escapeHtml(c.address_text || `${Number(c.latitude).toFixed(4)}, ${Number(c.longitude).toFixed(4)}`)} &bull; ${this.escapeHtml(c.status)} &bull; ${this.escapeHtml(timeTxt)}</div>
        </div>
      `;
    }).join("");

    listEl.querySelectorAll(".notif-item").forEach((el) => {
      el.addEventListener("click", () => {
        const cid = Number(el.getAttribute("data-cmp-id"));
        this.markAuthorityNotificationsSeen([cid]);
        const drop = document.getElementById("authNotifDropdown");
        if (drop) drop.style.display = "none";
        this.switchSection("complaints");
        setTimeout(() => this.selectComplaint(cid), 120);
      });
    });
  }

  _engSeenStorageKey() {
    const engId = this.state.currentUser ? this.state.currentUser.id : "0";
    return `aquapilot_eng_seen_wo_${engId}`;
  }

  markEngineerNotificationsSeen(ids) {
    (ids || []).forEach((id) => this.state.engNotifSeenIds.add(Number(id)));
    sessionStorage.setItem(
      this._engSeenStorageKey(),
      JSON.stringify(Array.from(this.state.engNotifSeenIds))
    );
    this.updateEngineerNotifications(this.state.engineerWorkOrders || [], true);
  }

  updateEngineerNotifications(orders, silent = false) {
    if (!this.state.currentUser) return;
    const engId = String(this.state.currentUser.id);
    if (this.state.engNotifInitializedFor !== engId) {
      this.state.engNotifInitializedFor = engId;
      this.state.engNotifKnownIds = new Set((orders || []).map((w) => Number(w.id)));
      try {
        this.state.engNotifSeenIds = new Set(JSON.parse(sessionStorage.getItem(this._engSeenStorageKey()) || "[]"));
      } catch (e) {
        this.state.engNotifSeenIds = new Set();
      }
    } else {
      const newWos = [];
      (orders || []).forEach((w) => {
        if (!this.state.engNotifKnownIds.has(Number(w.id))) {
          newWos.push(w);
          this.state.engNotifKnownIds.add(Number(w.id));
        }
      });
      if (newWos.length > 0 && silent) {
        const latest = newWos[0];
        this.showToast(
          `🔔 New work order assigned: ${latest.order_code} (Pipe ${latest.suspected_pipe})`,
          "warning"
        );
      }
    }

    const sorted = [...(orders || [])].sort((a, b) => Number(b.id) - Number(a.id));
    const isUnread = (w) => {
      if (this.state.engNotifSeenIds.has(Number(w.id))) return false;
      return !["Completed", "Resolved", "Verified and Closed", "Closed"].includes(w.status);
    };
    const unreadCount = sorted.filter(isUnread).length;

    const badge = document.getElementById("engNotifBadge");
    const bellBtn = document.getElementById("engNotifBellBtn");
    if (badge) {
      badge.textContent = unreadCount > 99 ? "99+" : String(unreadCount);
      badge.style.display = unreadCount > 0 ? "inline-block" : "none";
    }
    if (bellBtn) {
      bellBtn.classList.toggle("has-unread", unreadCount > 0);
    }

    const listEl = document.getElementById("engNotifList");
    if (!listEl) return;
    if (!sorted.length) {
      listEl.innerHTML = '<div class="notif-empty">No work orders currently assigned to you.</div>';
      return;
    }

    listEl.innerHTML = sorted.slice(0, 20).map((wo) => {
      const unread = isUnread(wo);
      const prioCls = (wo.priority === "Critical" || wo.priority === "High") ? "badge-critical" : "badge-warning";
      const timeTxt = wo.assigned_at || wo.created_at ? new Date(wo.assigned_at || wo.created_at).toLocaleString() : "";
      return `
        <div class="notif-item ${unread ? "unread" : ""}" data-wo-id="${wo.id}">
          <div class="notif-item-top">
            <strong>${unread ? "🔔 " : ""}${this.escapeHtml(wo.order_code)} &bull; Pipe ${this.escapeHtml(wo.suspected_pipe)}</strong>
            <span class="badge ${prioCls}" style="font-size:10px;">${this.escapeHtml(wo.priority)}</span>
          </div>
          <div>${wo.complaint_code ? `Complaint ${this.escapeHtml(wo.complaint_code)} · ` : ""}Incident INC-${wo.incident_id} (${this.escapeHtml(wo.status)})</div>
          <div class="notif-item-meta">${wo.location_desc ? `📍 ${this.escapeHtml(wo.location_desc)} &bull; ` : ""}${this.escapeHtml(timeTxt)}</div>
        </div>
      `;
    }).join("");

    listEl.querySelectorAll(".notif-item").forEach((el) => {
      el.addEventListener("click", () => {
        const woid = Number(el.getAttribute("data-wo-id"));
        this.markEngineerNotificationsSeen([woid]);
        const drop = document.getElementById("engNotifDropdown");
        if (drop) drop.style.display = "none";
        // Ensure All filter is active so the card is visible and scroll smoothly to it
        const allFilterBtn = document.querySelector('.eng-filter-btn[data-filter="all"]');
        if (allFilterBtn && this.state.engineerFilter !== "all") {
          allFilterBtn.click();
        }
        setTimeout(() => {
          const card = document.getElementById(`engOrderCard_${woid}`);
          if (card) {
            card.scrollIntoView({ behavior: "smooth", block: "center" });
            card.style.boxShadow = "0 0 0 3px #0284c7";
            setTimeout(() => { card.style.boxShadow = ""; }, 2200);
          }
        }, 60);
      });
    });
  }

  // ==========================================
  // Performance Module
  // ==========================================
  bindPerformanceEvents() {
    const btn = document.getElementById("runPerformanceTestsBtn");
    if (btn) {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        btn.textContent = "Running Test Suite (5 Scenarios)...";
        try {
          const res = await fetch(`${this.apiBase}/api/performance/run-tests`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ scenario_count: 5 }),
          });
          const metrics = await res.json();
          this.renderPerformanceMetrics(metrics);
          this.showToast("5 Automated validation scenarios executed!", "success");
        } catch (err) {
          this.showToast("Performance run failed", "error");
        } finally {
          btn.disabled = false;
          btn.textContent = "Run Automated Test Scenarios";
        }
      });
    }
  }

  renderPerformanceMetrics(m) {
    document.getElementById("perfTop1").textContent = `${m.top1_hit_rate.toFixed(1)}%`;
    document.getElementById("perfTop3").textContent = `${m.top3_hit_rate.toFixed(1)}%`;
    document.getElementById("perfFalseAlarm").textContent = `${m.false_alarm_rate.toFixed(1)}%`;
    document.getElementById("perfFeasible").textContent = `${m.feasible_rec_rate.toFixed(1)}%`;
    document.getElementById("perfSimSuccess").textContent = `${m.simulation_success_rate.toFixed(1)}%`;
    document.getElementById("perfDelay").textContent = `${m.avg_detection_delay_hours.toFixed(1)} hrs`;
    document.getElementById("perfCompTime").textContent = `${m.avg_computation_time_sec.toFixed(2)} s`;
    document.getElementById("perfViolations").textContent = `${m.critical_facility_violations}`;
    document.getElementById("perfLastRunText").textContent = `Calculated across ${m.scenario_count} verified scenarios.`;
  }

  // ==========================================
  // Toast Notifications
  // ==========================================
  showToast(message, type = "info") {
    const container = document.getElementById("toastContainer");
    if (!container) return;
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
      toast.remove();
    }, 4000);
  }
}

// Instantiate App
window.addEventListener("DOMContentLoaded", () => {
  window.app = new AquaPilotApp();
});
