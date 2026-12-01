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
      },
      decisionNodeComparisons: [],
      decisionStrategies: [],
      activeDecisionStratIdx: 2,
      leafletMaps: {},
      leafletOverlayGroups: {},
      leafletBounds: {},
      leafletNetworkKey: {},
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
    this.bindEngineerEvents();
    this.bindPerformanceEvents();
    this.initCharts();

    // Check backend health & initial data
    await this.checkBackendHealth();
    this.checkInitialSession();

    // Start runtime live synchronization loop (polls every 2.5s for live updates)
    this.startRuntimeLiveSync();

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
    if (savedUser && savedPortal) {
      try {
        const parsed = JSON.parse(savedUser);
        this.setSession(parsed, savedPortal, false);
        return;
      } catch (e) {
        console.warn("Invalid session cache:", e);
      }
    }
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

  logout() {
    sessionStorage.removeItem("aquapilot_user");
    sessionStorage.removeItem("aquapilot_portal");
    this.state.currentUser = null;
    this.state.currentPortal = null;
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
    }
  }

  // ==========================================
  // Network Module
  // ==========================================
  bindNetworkEvents() {
    const form = document.getElementById("networkUploadForm");
    if (form) {
      form.addEventListener("submit", async (e) => {
        e.preventDefault();
        const fileInput = document.getElementById("networkFileInput");
        if (!fileInput.files.length) return;

        const formData = new FormData();
        formData.append("file", fileInput.files[0]);

        const uploadBtn = document.getElementById("uploadNetworkBtn");
        uploadBtn.disabled = true;
        uploadBtn.textContent = "Parsing EPANET Network...";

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
          this.showToast(`Network "${network.name}" loaded successfully!`, "success");
          await this.loadActiveNetwork();
        } catch (err) {
          this.showToast(`Network load error: ${err.message}`, "error");
        } finally {
          uploadBtn.disabled = false;
          uploadBtn.textContent = "Load Network";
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
          const res = await fetch(`${this.apiBase}/api/network/upload`, { method: "POST", body: formData });
          const network = await res.json();
          this.state.activeNetwork = network;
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
          const res = await fetch(`${this.apiBase}/api/network/upload`, { method: "POST", body: formData });
          const network = await res.json();
          this.state.activeNetwork = network;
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

    if (pill) pill.textContent = `${net.name} (v${net.version})`;
    if (ovStatus) ovStatus.textContent = "Online (Active)";
    if (ovDetails) ovDetails.textContent = `${net.elements.junctions} Nodes, ${net.elements.pipes} Pipes`;

    if (summaryBox) {
      summaryBox.innerHTML = `
        <div class="stat-line"><span>Model:</span><strong>${net.filename}</strong></div>
        <div class="stat-line"><span>Junctions:</span><strong>${net.elements.junctions}</strong></div>
        <div class="stat-line"><span>Pipes:</span><strong>${net.elements.pipes}</strong></div>
        <div class="stat-line"><span>Reservoirs:</span><strong>${net.elements.reservoirs}</strong></div>
        <div class="stat-line"><span>Tanks:</span><strong>${net.elements.tanks}</strong></div>
        <div class="stat-line"><span>Pumps / Valves:</span><strong>${net.elements.pumps} / ${net.elements.valves}</strong></div>
        <div class="stat-line"><span>Coordinates:</span><strong>${net.has_coordinates ? "Layout Coords (.inp)" : "Auto-Generated"}</strong></div>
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
        this.renderNodeAllocationsDirectory(elements);
      }
    } catch (e) {
      console.warn("Failed to load detailed elements:", e);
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
            this.renderNetworkSchematic(this.state.networkElements, "networkMap");
          }
        });
      }
    });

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
      "Government Building": { icon: "🏛️", color: "#475569", bg: "#f1f5f9", chipClass: "type-gov", short: "Gov", isCritical: false },
      "Water Treatment Plant": { icon: "💧", color: "#059669", bg: "#d1fae5", chipClass: "type-storage", short: "WTP", isCritical: true },
      "Storage House": { icon: "🏭", color: "#7c3aed", bg: "#f3e8ff", chipClass: "type-storage", short: "Storage", isCritical: false },
      "Shop": { icon: "🏪", color: "#0d9488", bg: "#ccfbf1", chipClass: "type-shop", short: "Shop", isCritical: false },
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
        const targetZoom = this.state.networkElements.is_geo
          ? Math.max(map.getZoom(), 16)
          : Math.max(map.getZoom(), 1.25);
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
    const bp = node.baseline_pressure ?? node.nominal_pressure ?? "--";
    const cp = node.current_pressure ?? bp;
    const diff = typeof node.pressure_diff === "number" ? node.pressure_diff : 0;
    const pipeLinksHtml = (node.connected_pipes || []).map((pid) =>
      `<button type="button" class="btn btn-sm btn-outline" style="padding:1px 6px; font-size:11px;" onclick="app.selectMapPipe('${this.escapeHtml(pid)}')">Pipe ${this.escapeHtml(pid)}</button>`
    ).join(" ");

    const itemsHtml = allocs.map((b) => {
      const m = this.getBuildingMeta(b.building_type);
      const connLabel = b.connection_kind === "confirmed" ? "✅ Confirmed Connection" : "📐 Estimated Service Area";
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
      </div>
      <div style="margin-bottom:8px;">
        <span class="text-muted" style="display:block; margin-bottom:3px;">Connected Pipes:</span>
        <div style="display:flex; flex-wrap:wrap; gap:4px;">${pipeLinksHtml || '<span class="text-muted">None</span>'}</div>
      </div>
      <div style="font-weight:600; color:#1e293b; margin-bottom:4px;">Connected Facilities &amp; Buildings (${allocs.length}):</div>
      ${itemsHtml || '<div class="text-muted">No buildings associated.</div>'}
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

    insp.innerHTML = `
      <h4>
        <span>📏 Pipe ${this.escapeHtml(pipe.id)}</span>
        <button type="button" class="inspector-close" onclick="document.getElementById('mapNodeInspector').style.display='none';">&times;</button>
      </h4>
      <div style="margin-bottom:8px;">Status: ${statusBadge}</div>
      <div class="inspector-kv-grid">
        <div><span class="text-muted">Start Node:</span><br><a href="#" onclick="app.selectMapNode('${this.escapeHtml(pipe.start_node)}');return false;"><strong>${this.escapeHtml(pipe.start_node)}</strong></a></div>
        <div><span class="text-muted">End Node:</span><br><a href="#" onclick="app.selectMapNode('${this.escapeHtml(pipe.end_node)}');return false;"><strong>${this.escapeHtml(pipe.end_node)}</strong></a></div>
        <div><span class="text-muted">Length:</span><br><strong>${pipe.length} m</strong></div>
        <div><span class="text-muted">Diameter:</span><br><strong>${pipe.diameter_mm || (pipe.diameter * 1000).toFixed(0)} mm</strong></div>
        <div><span class="text-muted">Material:</span><br><strong>${this.escapeHtml(pipe.material || 'EPANET Conduit')}</strong></div>
        <div><span class="text-muted">Roughness:</span><br><strong>C = ${pipe.roughness}</strong></div>
        <div><span class="text-muted">Baseline Flow:</span><br><strong>${pipe.baseline_flow_lps ?? 0} L/s</strong></div>
        <div><span class="text-muted">Current Flow:</span><br><strong>${pipe.current_flow_lps ?? 0} L/s</strong></div>
      </div>
      ${candMatch ? `<div class="inspector-item" style="border-left-color:#ea580c;"><strong>Localisation Match #${candMatch.rank}</strong><br>RMSE: ${candMatch.matching_error} m · Confidence: ${candMatch.confidence_score}%</div>` : ""}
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
    const select = document.getElementById("burstPipeSelect");
    if (!select) return;
    select.innerHTML = '<option value="">Select a target pipe...</option>';
    if (Array.isArray(pipes)) {
      pipes.forEach((p) => {
        const opt = document.createElement("option");
        opt.value = p.id;
        opt.textContent = `Pipe ${p.id} (${p.start_node} → ${p.end_node}, L=${p.length}m, D=${p.diameter}mm)`;
        select.appendChild(opt);
      });
      if (pipes.length > 0) {
        select.selectedIndex = 1;
      }
    }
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

  renderNetworkSchematic(elements, targetContainerId = "networkMap", strategyOverlay = null, forceFit = false) {
    const container = document.getElementById(targetContainerId);
    const isMainMap = targetContainerId === "networkMap";
    const placeholder = isMainMap ? document.getElementById("mapPlaceholder") : null;
    const badge = isMainMap ? document.getElementById("mapModeBadge") : null;
    if (!container || !window.L) return;
    if (placeholder) placeholder.style.display = "none";

    const nodes = (elements.junctions || []).concat(elements.reservoirs || [], elements.tanks || []);
    if (!nodes.length) return;

    const isGeo = Boolean(elements.is_geo);
    if (badge) {
      badge.textContent = isGeo
        ? "GIS Street Map (Confirmed Geo Coordinates)"
        : "Simulated Neighbourhood GIS Map (Non-Geo .inp)";
      badge.className = isGeo ? "badge badge-success" : "badge badge-info";
    }

    const layers = this.state.mapLayers || {
      roadsBuildings: true,
      pipesJunctions: true,
      nodeIds: true,
      pipeIds: true,
      valvesPumpsSensors: true,
      criticalFacilities: true,
      affectedAreas: true,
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

    let minX = Math.min(...nodes.map((n) => n.x));
    let maxX = Math.max(...nodes.map((n) => n.x));
    let minY = Math.min(...nodes.map((n) => n.y));
    let maxY = Math.max(...nodes.map((n) => n.y));
    if (minX === maxX) { minX -= 10; maxX += 10; }
    if (minY === maxY) { minY -= 10; maxY += 10; }

    let worldBounds;
    const nodeLatLngMap = {};
    if (isGeo) {
      nodes.forEach((n) => { nodeLatLngMap[n.id] = L.latLng(n.y, n.x); });
      worldBounds = { minX, maxX, minY, maxY };
    } else {
      const spanX = maxX - minX;
      const spanY = maxY - minY;
      const aspect = spanX / spanY;
      const worldH = 600;
      const worldW = Math.max(450, Math.min(1200, worldH * aspect));
      nodes.forEach((n) => {
        const sx = ((n.x - minX) / spanX) * worldW;
        const sy = ((n.y - minY) / spanY) * worldH;
        nodeLatLngMap[n.id] = L.latLng(sy, sx);
      });
      worldBounds = { minX: 0, maxX: worldW, minY: 0, maxY: worldH };
    }

    if (!this.state.leafletNodeCoords) this.state.leafletNodeCoords = {};
    this.state.leafletNodeCoords[targetContainerId] = nodeLatLngMap;

    const netKey = `${this.state.activeNetwork ? this.state.activeNetwork.id : 'x'}_${nodes.length}_${isGeo}`;
    const existingMap = this.state.leafletMaps[targetContainerId];
    const isSameNetwork = existingMap && this.state.leafletNetworkKey[targetContainerId] === netKey;

    let map = existingMap;
    if (!isSameNetwork) {
      if (existingMap) {
        existingMap.remove();
      }
      container.innerHTML = "";
      map = L.map(container, {
        crs: isGeo ? L.CRS.EPSG3857 : L.CRS.Simple,
        preferCanvas: true,
        zoomControl: false,
        minZoom: isGeo ? 2 : -2,
        maxZoom: isGeo ? 19 : 5,
        zoomSnap: 0.25,
        attributionControl: isGeo,
      });
      this.state.leafletMaps[targetContainerId] = map;
      this.state.leafletNetworkKey[targetContainerId] = netKey;
      if (isMainMap) this.state.leafletMap = map;

      if (isGeo) {
        const fallbackCanvas = this.createNeighbourhoodCanvasLayer(elements, nodeLatLngMap, worldBounds, true);
        const tileLayer = L.tileLayer("https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png", {
          attribution: "© OpenStreetMap & CARTO",
          maxZoom: 19,
        });
        let tileErrCount = 0;
        tileLayer.on("tileerror", () => {
          tileErrCount++;
          if (tileErrCount === 1 && !map.hasLayer(fallbackCanvas)) {
            fallbackCanvas.addTo(map);
            if (badge) badge.textContent = "Simulated Neighbourhood Background (Offline Tiles)";
          }
        });
        tileLayer.addTo(map);
      } else {
        const bgLayer = this.createNeighbourhoodCanvasLayer(elements, nodeLatLngMap, worldBounds, false);
        bgLayer.addTo(map);

        const WatermarkCtrl = L.Control.extend({
          options: { position: "bottomleft" },
          onAdd() {
            const div = L.DomUtil.create("div", "gis-watermark-pill");
            div.innerHTML = "Simulated Neighbourhood Background (Non-Geo .inp) &bull; <strong>Solid</strong>: Confirmed Conn. | <strong>Dashed</strong>: Estimated Service Area";
            return div;
          },
        });
        new WatermarkCtrl().addTo(map);
      }

      this.state.leafletOverlayGroups[targetContainerId] = L.layerGroup().addTo(map);
    } else {
      map.invalidateSize();
    }

    const overlayGroup = this.state.leafletOverlayGroups[targetContainerId];
    overlayGroup.clearLayers();

    const canvasRenderer = L.canvas({ padding: 0.5 });
    const isDense = elements.junctions.length > 25;
    const isVeryDense = elements.junctions.length > 200;

    // 1. Affected & Isolated Areas Layer
    if (layers.affectedAreas) {
      const worldSpan = Math.max(worldBounds.maxX - worldBounds.minX, worldBounds.maxY - worldBounds.minY);
      const zoneRadius = isGeo ? 120 : (isVeryDense ? worldSpan * 0.012 : (isDense ? worldSpan * 0.038 : worldSpan * 0.075));
      elements.junctions.forEach((j) => {
        const ll = nodeLatLngMap[j.id];
        if (!ll) return;
        if (isolatedNodesSet.has(j.id)) {
          L.circle(ll, {
            renderer: canvasRenderer,
            radius: zoneRadius,
            color: "#7c3aed",
            weight: 1.5,
            dashArray: "5,4",
            fillColor: "#7c3aed",
            fillOpacity: 0.14,
          }).addTo(overlayGroup);
        } else if (affectedNodesSet.has(j.id) || j.is_abnormal) {
          L.circle(ll, {
            renderer: canvasRenderer,
            radius: zoneRadius,
            color: "#dc2626",
            weight: 1.4,
            dashArray: "4,3",
            fillColor: "#ef4444",
            fillOpacity: 0.15,
          }).addTo(overlayGroup);
        }
      });
    }

    // 2. Water Distribution Pipelines Layer
    if (layers.pipesJunctions) {
      elements.pipes.forEach((pipe) => {
        const ll1 = nodeLatLngMap[pipe.start_node];
        const ll2 = nodeLatLngMap[pipe.end_node];
        if (!ll1 || !ll2) return;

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

        const baseW = isVeryDense ? 2.2 : (pipe.pipe_class === "trunk" ? 5.2 : (pipe.pipe_class === "distribution" ? 3.6 : 2.5));
        const weight = isSelPipe ? baseW + 2.5 : (isBurst || cand ? baseW + 1.5 : baseW);

        if (!isVeryDense) {
          L.polyline([ll1, ll2], {
            renderer: canvasRenderer,
            color: "#ffffff",
            weight: weight + 2.5,
            opacity: 0.9,
            interactive: false,
          }).addTo(overlayGroup);
        }

        L.polyline([ll1, ll2], {
          renderer: canvasRenderer,
          color: isSelPipe ? "#eab308" : pColor,
          weight,
          dashArray: dash,
          opacity: 0.95,
        })
          .bindTooltip(`Pipe ${pipe.id} (${pipe.diameter_mm || pipe.diameter}mm · ${pipe.current_flow_lps ?? 0} L/s)`, { sticky: true })
          .on("click", () => { if (isMainMap) this.selectMapPipe(pipe.id); })
          .addTo(overlayGroup);

        const midLL = L.latLng((ll1.lat + ll2.lat) / 2, (ll1.lng + ll2.lng) / 2);
        if (isBurst && !isIsolated) {
          L.marker(midLL, {
            icon: L.divIcon({
              className: "",
              html: `<div style="background:#fee2e2;border:2px solid #dc2626;border-radius:50%;width:24px;height:24px;display:flex;align-items:center;justify-content:center;font-size:13px;box-shadow:0 2px 6px rgba(220,38,38,0.4);">💥</div>`,
              iconSize: [24, 24],
              iconAnchor: [12, 12],
            }),
          }).on("click", () => { if (isMainMap) this.selectMapPipe(pipe.id); }).addTo(overlayGroup);
        } else if (cand) {
          L.marker(midLL, {
            icon: L.divIcon({
              className: "",
              html: `<div style="background:#ea580c;color:#fff;padding:1px 5px;border-radius:4px;font-size:9.5px;font-weight:700;white-space:nowrap;border:1px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,0.25);">#${cand.rank} ${this.escapeHtml(pipe.id)} (${cand.matching_error}m)</div>`,
              iconSize: [70, 18],
              iconAnchor: [35, 9],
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

    // 3. Service Connections & Building/Facility Markers
    const byNode = {};
    buildings.forEach((b) => {
      if (!byNode[b.connected_node]) byNode[b.connected_node] = [];
      byNode[b.connected_node].push(b);
    });

    const worldSpan = Math.max(worldBounds.maxX - worldBounds.minX, worldBounds.maxY - worldBounds.minY);
    const bRadBase = isGeo ? 0.00045 : (isVeryDense ? worldSpan * 0.008 : (isDense ? worldSpan * 0.032 : worldSpan * 0.068));

    const bPositions = [];
    Object.keys(byNode).forEach((nodeId, nIdx) => {
      const nLL = nodeLatLngMap[nodeId];
      if (!nLL) return;
      const items = byNode[nodeId];
      const baseAngle = (nIdx * 0.85) + 0.4;
      items.forEach((b, k) => {
        const angle = baseAngle + (2 * Math.PI * k) / Math.max(1, items.length);
        const ring = k < 4 ? 1 : 1.4;
        const r = bRadBase * ring;
        const bLL = L.latLng(nLL.lat + Math.sin(angle) * r, nLL.lng + Math.cos(angle) * r);
        bPositions.push({ b, bLL, nLL });
      });
    });

    bPositions.forEach(({ b, bLL, nLL }) => {
      const m = this.getBuildingMeta(b.building_type);
      if (m.isCritical && !layers.criticalFacilities) return;
      if (!m.isCritical && !layers.roadsBuildings) return;
      if (filterType !== "All" && b.building_type !== filterType) return;

      const isNodeSel = selectedNode && selectedNode === b.connected_node;
      L.polyline([nLL, bLL], {
        renderer: canvasRenderer,
        color: isNodeSel ? "#eab308" : m.color,
        weight: isNodeSel ? 2.6 : (b.connection_kind === "confirmed" ? 2.0 : 1.4),
        dashArray: b.connection_kind === "confirmed" ? null : "4,3",
        opacity: selectedNode ? (isNodeSel ? 0.98 : 0.18) : (b.connection_kind === "confirmed" ? 0.9 : 0.72),
        interactive: false,
      }).addTo(overlayGroup);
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
        }).bindPopup(`<strong>Valve ${this.escapeHtml(valve.id)} (${valve.valve_type})</strong><br>Status: ${isClosed ? 'CLOSED' : valve.status}`).addTo(overlayGroup);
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
              iconSize: [isDense ? 48 : 70, 34],
              iconAnchor: [isDense ? 24 : 35, 14],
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
            radius: isVeryDense ? 3.2 : (isSel ? 8.5 : (isDense ? 4.8 : 6.8)),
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

    // 6. Facility & Building Markers Layer
    bPositions.forEach(({ b, bLL }) => {
      const m = this.getBuildingMeta(b.building_type);
      if (m.isCritical && !layers.criticalFacilities) return;
      if (!m.isCritical && !layers.roadsBuildings) return;
      if (filterType !== "All" && b.building_type !== filterType) return;

      const isNodeSel = selectedNode && selectedNode === b.connected_node;
      let protCls = "";
      if (m.isCritical && (strategyOverlay || hState.phase === "burst" || hState.phase === "localised" || hState.phase === "repaired")) {
        const jObj = (elements.junctions || []).find((j) => j.id === b.connected_node);
        const curP = overlayPressures ? overlayPressures[b.connected_node] : (jObj ? jObj.current_pressure : 30);
        if (typeof curP === "number") {
          protCls = curP >= b.required_pressure ? "prot-ok" : "prot-warn";
        }
      }

      if (isVeryDense && b.building_type === "House") {
        L.circleMarker(bLL, {
          renderer: canvasRenderer,
          radius: 3.2,
          color: "#64748b",
          weight: 0.7,
          fillColor: "#fef3c7",
          fillOpacity: 0.9,
        })
          .bindTooltip(`${m.icon} ${b.name} (Node ${b.connected_node})`)
          .on("click", () => { if (isMainMap) this.selectMapBuilding(b.id); })
          .addTo(overlayGroup);
        return;
      }

      const isHouse = b.building_type === "House";
      const showCaption = !isHouse && (layers.nodeIds || isNodeSel || m.isCritical) && (!isDense || b.building_type === "Hospital" || b.building_type === "Fire Station" || isNodeSel);
      const shortName = b.name.replace("City General ", "").replace("Metro Central ", "").replace("Municipal Supply ", "");
      const pinHtml = `
        <div class="gis-building-pin" style="opacity:${selectedNode && !isNodeSel ? 0.35 : 1};">
          <div class="gis-building-badge ${isHouse ? (isDense ? 'house-pin dense' : 'house-pin') : ''} ${protCls}" style="border-color:${isNodeSel ? '#eab308' : m.color};">${m.icon}</div>
          ${showCaption ? `<span class="gis-building-caption">${this.escapeHtml(shortName)}</span>` : ""}
        </div>
      `;

      const pinW = isHouse && isDense ? 14 : (showCaption ? 86 : 24);
      const pinH = isHouse && isDense ? 14 : (showCaption ? 38 : 24);
      L.marker(bLL, {
        icon: L.divIcon({
          className: "",
          html: pinHtml,
          iconSize: [pinW, pinH],
          iconAnchor: [pinW / 2, isHouse && isDense ? 7 : 12],
        }),
      })
        .bindTooltip(`${m.icon} ${b.name} (${b.building_type}) · Node ${b.connected_node} [${b.connection_kind === 'confirmed' ? 'Confirmed' : 'Estimated'}]`)
        .on("click", () => { if (isMainMap) this.selectMapBuilding(b.id); })
        .addTo(overlayGroup);
    });

    const allLatLngs = Object.values(nodeLatLngMap).concat(bPositions.slice(0, 200).map((x) => x.bLL));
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

    if (compBtn) {
      compBtn.addEventListener("click", async () => {
        compBtn.disabled = true;
        compBtn.textContent = "Simulating Strategies...";

        try {
          const res = await fetch(`${this.apiBase}/api/decision/compare`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              scenario_id: this.state.activeScenarioId,
              candidate_pipe_id: this.state.activeScenarioPipe,
            }),
          });

          if (!res.ok) throw new Error("Strategy comparison failed");
          const data = await res.json();
          const strats = data.strategies;

          const formatFacSummary = (strat, fallbackBadge) => {
            const impacts = strat.facility_impact || [];
            if (!impacts.length) return fallbackBadge;
            const prim = impacts[0];
            const violatedCount = impacts.filter((i) => !i.compliant).length;
            if (violatedCount > 0) {
              return `<span class="badge badge-critical">${violatedCount}/${impacts.length} Violated (${prim.pressure_m}m)</span>`;
            }
            return `<span class="badge badge-success">All ${impacts.length} Protected (${prim.pressure_m}m)</span>`;
          };

          // Strategy A
          const sA = strats.find((s) => s.strategy_name.includes("Do Nothing")) || strats[0];
          document.getElementById("lossDoNothing").textContent = `${sA.burst_water_loss} m³`;
          document.getElementById("unservedDoNothing").textContent = `${sA.unserved_demand} m³`;
          const pA0 = (sA.facility_impact && sA.facility_impact[0]) ? sA.facility_impact[0].pressure_m : 16.2;
          document.getElementById("hospitalDoNothing").innerHTML = `<span class="badge badge-warning">Leak Active (${pA0}m)</span>`;
          document.getElementById("feasibilityDoNothing").innerHTML = `<span class="badge badge-critical">${sA.feasibility ? "Feasible" : "Infeasible"}</span>`;

          // Strategy B
          const sB = strats.find((s) => s.strategy_name.includes("Nearest")) || strats[1];
          document.getElementById("lossNearest").textContent = `${sB.burst_water_loss} m³`;
          document.getElementById("unservedNearest").textContent = `${sB.unserved_demand} m³`;
          document.getElementById("valvesNearest").textContent = sB.valves_closed.join(", ") || "Valve V1";
          document.getElementById("hospitalNearest").innerHTML = formatFacSummary(sB, '<span class="badge badge-critical">Violated (&lt;20m)</span>');
          document.getElementById("feasibilityNearest").innerHTML = sB.feasibility
            ? '<span class="badge badge-warning">Sub-Optimal (High Unserved)</span>'
            : '<span class="badge badge-critical">Rejected (Facility Impact)</span>';

          // Strategy C
          const sC = strats.find((s) => s.strategy_name.includes("Optimised") || s.is_recommended) || strats[2];
          document.getElementById("lossOptimised").textContent = `${sC.burst_water_loss} m³`;
          document.getElementById("unservedOptimised").textContent = `${sC.unserved_demand} m³`;
          document.getElementById("valvesOptimised").textContent = sC.valves_closed.join(", ");
          document.getElementById("hospitalOptimised").innerHTML = formatFacSummary(sC, '<span class="badge badge-success">Protected (24.8m)</span>');
          document.getElementById("feasibilityOptimised").innerHTML = '<span class="badge badge-success">Feasible & Optimal</span>';

          this.state.decisionStrategies = strats;
          this.state.decisionNodeComparisons = data.node_comparisons || [];
          const curNodes = (this.state.networkElements && this.state.networkElements.junctions) ? this.state.networkElements.junctions.length : 0;
          if (this.state.decisionNodeComparisons.length > 0 && curNodes !== this.state.decisionNodeComparisons.length) {
            await this.loadNetworkElements();
          }
          this.renderDecisionNodeComparisons(this.state.decisionNodeComparisons);
          this.selectDecisionMapStrategy(2);

          if (approveBtn) approveBtn.disabled = false;
          this.showToast(`Decision Arena evaluated all ${this.state.decisionNodeComparisons.length} network nodes & connected buildings!`, "success");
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
        try {
          const res = await fetch(`${this.apiBase}/api/incidents`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              suspected_pipe: pipe,
              location_desc: `District 4 Arterial corridor (Pipe ${pipe})`,
              severity: "Critical",
            }),
          });
          const incident = await res.json();
          this.showToast(`Incident ${incident.incident_code} generated and escalated to Municipal Authority!`, "success");
          await this.loadIncidents();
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
      this.switchSection("engineers");
    } catch (err) {
      this.showToast("Failed to dispatch work order", "error");
    }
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
  async loadEngineerPortalData() {
    if (!this.state.currentUser || this.state.currentPortal !== "engineer") return;
    try {
      const res = await fetch(`${this.apiBase}/api/engineers/${this.state.currentUser.id}/work-orders`);
      if (res.ok) {
        this.state.engineerWorkOrders = await res.json();
        this.updateEngineerKpis(this.state.engineerWorkOrders);
        this.renderEngineerOrders(this.state.engineerWorkOrders, this.state.engineerFilter);
      }
    } catch (err) {
      console.warn("Failed to load engineer work orders:", err);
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
          <button class="btn btn-primary" style="background:#0284c7; border-color:#0284c7;" onclick="app.advanceEngineerOrderWithDefault(${wo.id}, 'On Site', 'Arrived on site at Pipe ${wo.suspected_pipe}. Commencing physical acoustic & visual inspection.')">
            📍 Mark Reached Location (On Site)
          </button>
        `;
      } else if (wo.status === "On Site") {
        actionButtons = `
          <button class="btn btn-primary" style="background:#ea580c; border-color:#ea580c;" onclick="app.advanceEngineerOrderWithDefault(${wo.id}, 'Repair In Progress', 'Isolation valve closed. Pipe exposed; mechanical clamp & sleeve repair underway.')">
            🔧 Start Pipe Repair Operations
          </button>
        `;
      } else if (wo.status === "Repair In Progress" || wo.status === "In Progress") {
        actionButtons = `
          <button class="btn btn-primary" style="background:#059669; border-color:#059669;" onclick="app.promptCompleteEngineerOrder(${wo.id}, '${wo.suspected_pipe}')">
            🎉 Mark Problem Solved & Repaired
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
        <div class="engineer-order-card">
          <div class="engineer-order-header">
            <div>
              <span class="order-code-badge">${wo.order_code}</span>
              <span class="badge ${wo.priority === 'Critical' ? 'badge-critical' : 'badge-warning'}" style="margin-left:8px;">${wo.priority} Priority</span>
              <span class="badge badge-neutral" style="margin-left:6px;">Linked Incident: INC-${wo.incident_id}</span>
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
              <span class="text-muted" style="display:block; margin-bottom:2px;">Target Pipeline</span>
              <strong>Pipe ${wo.suspected_pipe}</strong>
            </div>
            <div>
              <span class="text-muted" style="display:block; margin-bottom:2px;">Assigned Field Engineer</span>
              <strong>${wo.engineer_name || (this.state.currentUser ? this.state.currentUser.name : 'Engineer')}</strong>
            </div>
            <div>
              <span class="text-muted" style="display:block; margin-bottom:2px;">Dispatched Timestamp</span>
              <span>${wo.created_at ? new Date(wo.created_at).toLocaleTimeString() : 'Recent'}</span>
            </div>
            <div>
              <span class="text-muted" style="display:block; margin-bottom:2px;">Resolution Status</span>
              <strong style="color: ${wo.status === 'Completed' ? '#059669' : '#0284c7'}">${wo.status}</strong>
            </div>
          </div>

          <div style="background:#f1f5f9; padding:10px 14px; border-radius:6px; margin-bottom:14px; font-size:12.5px; color:#334155;">
            <strong>Latest Repair Update / Status Notes:</strong>
            <p style="margin:4px 0 0 0; font-weight:500;">${wo.notes || 'Emergency burst investigation and valve isolation requested by Central Operations.'}</p>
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

  async advanceEngineerOrderWithDefault(woId, nextStatus, defaultNote) {
    const timeStr = new Date().toLocaleTimeString();
    const finalNote = `[${timeStr}] ${defaultNote}`;
    await this.advanceEngineerOrder(woId, nextStatus, finalNote);
  }

  async advanceEngineerOrder(woId, nextStatus, notes = null) {
    try {
      const body = { status: nextStatus };
      if (notes) body.notes = notes;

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
