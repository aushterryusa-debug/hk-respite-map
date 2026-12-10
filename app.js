(function () {
  "use strict";

  let DATA = window.RESPITE_DATA;
  if (!DATA || !Array.isArray(DATA.units)) {
    document.body.innerHTML = "<p style='padding:24px;font-family:sans-serif'>無法載入 data.js 資料，請確認 data.js 與 index.html 在同一資料夾。</p>";
    return;
  }

  const LIVE_DATA_URLS = [
    "https://raw.githubusercontent.com/aushterryusa-debug/hk-respite-map/main/data.json",
    "https://aushterryusa-debug.github.io/hk-respite-map/data.json"
  ];

  const SVC_ALL = "ALL";
  const SVC_TABS = [
    { id: "DRS", label: "日間暫顧" },
    { id: "RRS", label: "住宿暫顧" },
    { id: "EP", label: "緊急住宿" },
    { id: SVC_ALL, label: "全部服務" }
  ];

  const REGIONS = {
    hk_all: { center: [22.345, 114.135], zoom: 11 },
    island: { center: [22.275, 114.175], zoom: 13 },
    kowloon: { center: [22.323, 114.185], zoom: 13 },
    nt_east: { center: [22.395, 114.21], zoom: 12 },
    nt_west: { center: [22.39, 113.99], zoom: 12 }
  };

  const WEEKDAYS_ZH = ["日", "一", "二", "三", "四", "五", "六"];
  const LS_BOOKMARKS = "hk_respite_bookmarks_v1";
  const LS_FONT_LARGE = "hk_respite_font_large_v1";

  function getHkDateOffsetStr(offsetDays) {
    try {
      const target = new Date(Date.now() + offsetDays * 86400000);
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Hong_Kong",
        year: "numeric",
        month: "2-digit",
        day: "2-digit"
      }).formatToParts(target);
      const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
      return `${map.year}-${map.month}-${map.day}`;
    } catch {
      return new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
    }
  }

  let hkTodayStr = "";
  let hkTodayMd = "";
  let hkTomorrowMd = "";

  function syncDateAnchor(preserveSelection) {
    hkTodayStr = getHkDateOffsetStr(0);
    hkTodayMd = hkTodayStr.slice(5);
    hkTomorrowMd = getHkDateOffsetStr(1).slice(5);
    if (!preserveSelection) {
      const defaultDayIdx = Array.isArray(DATA.days) ? DATA.days.indexOf(hkTodayMd) : -1;
      state.dayIdx = defaultDayIdx >= 0 ? defaultDayIdx : 0;
    } else if (Array.isArray(DATA.days) && state.dayIdx >= DATA.days.length) {
      state.dayIdx = 0;
    }
  }

  const state = {
    svc: "DRS",
    dayIdx: 0,
    district: "全部地區",
    category: "全部類別",
    search: "",
    onlyVacant: false,
    onlyBookmarked: false,
    sortKey: "vacancy",
    selectedUnitId: null,
    selectedPinGroup: null,
    mobileView: "map",
    userLoc: null,
    bookmarks: loadBookmarks(),
    fontLarge: localStorage.getItem(LS_FONT_LARGE) === "1"
  };

  syncDateAnchor(false);

  // DOM refs
  const els = {
    app: document.getElementById("app"),
    dataUpdatedLabel: document.getElementById("data-updated-label"),
    btnRefreshData: document.getElementById("btn-refresh-data"),
    btnFontToggle: document.getElementById("btn-font-toggle"),
    btnBookmarksToggle: document.getElementById("btn-bookmarks-toggle"),
    bookmarkCount: document.getElementById("bookmark-count"),
    btnGuideOpen: document.getElementById("btn-guide-open"),
    staleBanner: document.getElementById("stale-banner"),
    staleBannerText: document.getElementById("stale-banner-text"),
    btnStaleDismiss: document.getElementById("btn-stale-dismiss"),
    datePills: document.getElementById("date-pills"),
    tabMobileMap: document.getElementById("tab-mobile-map"),
    tabMobileList: document.getElementById("tab-mobile-list"),
    mobileListCount: document.getElementById("mobile-list-count"),
    serviceTabs: document.getElementById("service-tabs"),
    searchInput: document.getElementById("search-input"),
    btnSearchClear: document.getElementById("btn-search-clear"),
    selectDistrict: document.getElementById("select-district"),
    selectCategory: document.getElementById("select-category"),
    selectSort: document.getElementById("select-sort"),
    chipOnlyVacant: document.getElementById("chip-only-vacant"),
    chipOnlyBookmarked: document.getElementById("chip-only-bookmarked"),
    btnResetFilters: document.getElementById("btn-reset-filters"),
    kpiUnits: document.getElementById("kpi-units"),
    kpiWithVac: document.getElementById("kpi-with-vac"),
    kpiVacancies: document.getElementById("kpi-vacancies"),
    kpiVacLbl: document.getElementById("kpi-vac-lbl"),
    unitList: document.getElementById("unit-list"),
    btnLocateMe: document.getElementById("btn-locate-me"),
    btnZoomIn: document.getElementById("btn-zoom-in"),
    btnZoomOut: document.getElementById("btn-zoom-out"),
    btnZoomReset: document.getElementById("btn-zoom-reset"),
    detailPanel: document.getElementById("detail-panel"),
    detailContent: document.getElementById("detail-content"),
    guideModal: document.getElementById("guide-modal"),
    btnGuideClose: document.getElementById("btn-guide-close"),
    btnGuideOk: document.getElementById("btn-guide-ok"),
    toast: document.getElementById("toast")
  };

  // Map variables
  let map = null;
  let clusterGroup = null;
  let userMarker = null;
  let markerByGroupKey = new Map();
  let toastTimer = null;

  // Helpers
  function loadBookmarks() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_BOOKMARKS) || "[]");
      return new Set(Array.isArray(raw) ? raw.map(String) : []);
    } catch {
      return new Set();
    }
  }

  function saveBookmarks() {
    try {
      localStorage.setItem(LS_BOOKMARKS, JSON.stringify(Array.from(state.bookmarks)));
    } catch {
      // ignore storage errors
    }
  }

  function showToast(msg) {
    els.toast.textContent = msg;
    els.toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, 2800);
  }

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function getHkTodayStr() {
    return hkTodayStr;
  }

  function formatUpdated(iso) {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso || "");
    return m ? `${m[1]} ${m[2]}` : (iso || "—");
  }

  function parseDayMeta(md, idx) {
    const baseYear = Number((DATA.t || "2026-01-01").slice(0, 4)) || 2026;
    const baseMonth = Number((DATA.t || "2026-01-01").slice(5, 7)) || 1;
    const [mStr, dStr] = String(md).split("-");
    const m = Number(mStr);
    const d = Number(dStr);
    const year = m < baseMonth ? baseYear + 1 : baseYear;
    const dt = new Date(Date.UTC(year, m - 1, d));
    const dow = dt.getUTCDay();
    const wk = WEEKDAYS_ZH[dow];
    const isWeekend = dow === 0 || dow === 6;
    const prefix = md === hkTodayMd ? "今日 " : md === hkTomorrowMd ? "明日 " : "";
    return {
      md,
      wk,
      isWeekend,
      prefix,
      shortLabel: `${prefix}${md} (${wk})`,
      compactTop: `${wk}`,
      compactDate: dStr
    };
  }

  function getDayState(service, dayIdx) {
    if (service && Array.isArray(service.d) && service.d[dayIdx]) {
      const [md, vac, st] = service.d[dayIdx];
      return {
        md,
        vac: vac == null ? 0 : Number(vac),
        status: st === "a" ? "avail" : st === "f" ? "full" : "closed"
      };
    }
    const st = service.ts === "available" ? "avail" : service.ts === "full" ? "full" : "closed";
    return {
      md: DATA.days[dayIdx] || "",
      vac: service.tv || 0,
      status: st
    };
  }

  function servicesOf(unit, svcFilter) {
    if (svcFilter === SVC_ALL) return unit.sv || [];
    return (unit.sv || []).filter((s) => s.t === svcFilter);
  }

  function combinedDayStatus(svcs, dayIdx) {
    const states = svcs.map((s) => getDayState(s, dayIdx));
    if (states.some((x) => x.status === "avail" && x.vac > 0)) return "avail";
    if (states.some((x) => x.status === "full")) return "full";
    if (states.length > 0 && states.every((x) => x.status === "closed")) return "closed";
    return "full";
  }

  function unitDayVacancy(unit, svcFilter, dayIdx) {
    const svcs = servicesOf(unit, svcFilter);
    let total = 0;
    let hasOpen = false;
    for (const s of svcs) {
      const ds = getDayState(s, dayIdx);
      if (ds.status !== "closed") hasOpen = true;
      if (ds.status === "avail") total += ds.vac;
    }
    return { total, hasOpen, status: combinedDayStatus(svcs, dayIdx) };
  }

  function haversineKm(lat1, lng1, lat2, lng2) {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180;
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(lat1 * Math.PI / 180) *
      Math.cos(lat2 * Math.PI / 180) *
      Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function formatDistance(km) {
    if (km == null) return "";
    return km < 1 ? `${Math.round(km * 1000)}m` : `${km.toFixed(1)}km`;
  }

  function formatCapDetail(cd) {
    if (!cd) return "—";
    const parts = [];
    if (cd.MF != null) parts.push(`混合 ${cd.MF}`);
    if (cd.M != null) parts.push(`男 ${cd.M}`);
    if (cd.F != null) parts.push(`女 ${cd.F}`);
    return parts.join(" · ") || "—";
  }

  function genderPoolTag(cd) {
    if (!cd) return null;
    if (cd.M != null && cd.F != null) {
      return { text: "男女分池：請致電核實男／女位", warn: true };
    }
    if (cd.M != null && cd.F == null && cd.MF == null) {
      return { text: "限男性宿位", warn: false };
    }
    if (cd.F != null && cd.M == null && cd.MF == null) {
      return { text: "限女性宿位", warn: false };
    }
    return null;
  }

  function unitHasGenderSplit(unit, svcFilter) {
    return servicesOf(unit, svcFilter).some((s) => s.cd && s.cd.M != null && s.cd.F != null);
  }

  function hoursLabel(sh) {
    if (!sh || sh.length === 0) return "未列明／住宿性質（當作每日開放）";
    const map = {
      weekdays: "平日",
      saturday: "星期六",
      sunday: "星期日",
      public_holidays: "公眾假期"
    };
    return sh.map((x) => map[x] || x).join("、");
  }

  function statusBadgeText(status, vac) {
    if (status === "closed") return "休（唔開放）";
    if (status === "full") return "已滿";
    return `空缺 ${vac}`;
  }

  function computeFilteredUnits() {
    const q = state.search.trim().toLowerCase();
    let list = DATA.units.filter((u) => {
      if (servicesOf(u, state.svc).length === 0) return false;
      if (state.district !== "全部地區" && u.di !== state.district) return false;
      if (state.category !== "全部類別") {
        const cats = [...(u.st || []), ...(u.tg || [])];
        if (!cats.includes(state.category)) return false;
      }
      if (state.onlyBookmarked && !state.bookmarks.has(String(u.id))) return false;
      if (state.onlyVacant) {
        const dv = unitDayVacancy(u, state.svc, state.dayIdx);
        if (dv.status !== "avail" || dv.total <= 0) return false;
      }
      if (q) {
        const hay = [
          u.n,
          u.a,
          u.di,
          u.tel,
          ...(u.st || []),
          ...(u.tg || [])
        ].join(" ").toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list = list.slice();
    list.sort((a, b) => {
      if (state.sortKey === "distance" && state.userLoc) {
        const da = haversineKm(state.userLoc.lat, state.userLoc.lng, a.lat, a.lng);
        const db = haversineKm(state.userLoc.lat, state.userLoc.lng, b.lat, b.lng);
        return da - db;
      }
      if (state.sortKey === "name") {
        return a.n.localeCompare(b.n, "zh-Hant");
      }
      if (state.sortKey === "district") {
        const d = (a.di || "").localeCompare(b.di || "", "zh-Hant");
        return d !== 0 ? d : a.n.localeCompare(b.n, "zh-Hant");
      }
      const va = unitDayVacancy(a, state.svc, state.dayIdx);
      const vb = unitDayVacancy(b, state.svc, state.dayIdx);
      const sa = va.hasOpen ? va.total : -1;
      const sb = vb.hasOpen ? vb.total : -1;
      if (sb !== sa) return sb - sa;
      return a.n.localeCompare(b.n, "zh-Hant");
    });

    return list;
  }

  // Initialization
  function initDropdowns() {
    const districts = Array.from(new Set(DATA.units.map((u) => u.di).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, "zh-Hant"));
    els.selectDistrict.innerHTML = ["全部地區", ...districts]
      .map((d) => `<option value="${escapeHtml(d)}">${escapeHtml(d)}</option>`)
      .join("");

    const stSet = new Set();
    const tgSet = new Set();
    for (const u of DATA.units) {
      for (const s of (u.st || [])) stSet.add(s);
      for (const t of (u.tg || [])) tgSet.add(t);
    }
    const opts = [
      `<option value="全部類別">全部類別</option>`,
      `<optgroup label="服務單位類別">`,
      ...Array.from(stSet).sort((a, b) => a.localeCompare(b, "zh-Hant"))
        .map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`),
      `</optgroup>`,
      `<optgroup label="服務對象">`,
      ...Array.from(tgSet).sort((a, b) => a.localeCompare(b, "zh-Hant"))
        .map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`),
      `</optgroup>`
    ];
    els.selectCategory.innerHTML = opts.join("");
  }

  function initHeaderAndStale() {
    els.dataUpdatedLabel.textContent = `每小時自動更新｜最新：${formatUpdated(DATA.u)} (HKT)`;
    const hkToday = getHkTodayStr();
    if (DATA.t && hkToday > DATA.t) {
      els.staleBannerText.textContent = `注意：此頁面資料更新日期為 ${DATA.t}（香港今日為 ${hkToday}），請按「更新資料」或前往社署原網核實。`;
      els.staleBanner.hidden = false;
    } else {
      els.staleBanner.hidden = true;
    }
    applyFontScale();
    updateBookmarkHeader();
  }

  async function fetchLatestLiveData(manual = false) {
    if (location.protocol !== "http:" && location.protocol !== "https:") {
      if (manual) showToast("本地檔案模式，請部署後或重新執行更新腳本。");
      return;
    }
    if (manual && els.btnRefreshData) {
      els.btnRefreshData.disabled = true;
      els.btnRefreshData.textContent = "更新中...";
    }
    try {
      let fresh = null;
      for (const baseUrl of LIVE_DATA_URLS) {
        try {
          const resp = await fetch(`${baseUrl}?t=${Date.now()}`, { cache: "no-store" });
          if (!resp.ok) continue;
          const json = await resp.json();
          if (json && Array.isArray(json.units) && json.units.length >= 80) {
            fresh = json;
            break;
          }
        } catch {
          // try next source
        }
      }
      if (!fresh) {
        if (manual) showToast("暫時未能連線取得最新資料，請稍後再試。");
        return;
      }
      const isNewer = fresh.u && fresh.u !== DATA.u;
      if (isNewer) {
        const prevSelectedMd = Array.isArray(DATA.days) ? DATA.days[state.dayIdx] : null;
        DATA = fresh;
        syncDateAnchor(true);
        if (prevSelectedMd && Array.isArray(DATA.days)) {
          const keptIdx = DATA.days.indexOf(prevSelectedMd);
          if (keptIdx >= 0) state.dayIdx = keptIdx;
        }
        initDropdowns();
        els.selectDistrict.value = state.district;
        els.selectCategory.value = state.category;
        initHeaderAndStale();
        updateAll();
        showToast(`已同步社署最新資料（${formatUpdated(DATA.u).slice(11)}）`);
      } else {
        initHeaderAndStale();
        if (manual) showToast(`已經係最新每小時資料（${formatUpdated(DATA.u).slice(11)}）`);
      }
    } finally {
      if (manual && els.btnRefreshData) {
        els.btnRefreshData.disabled = false;
        els.btnRefreshData.textContent = "🔄 更新資料";
      }
    }
  }

  function applyFontScale() {
    document.documentElement.classList.toggle("font-large", state.fontLarge);
    els.btnFontToggle.setAttribute("aria-pressed", state.fontLarge ? "true" : "false");
    els.btnFontToggle.textContent = state.fontLarge ? "字體：特大" : "字體：標準";
  }

  function updateBookmarkHeader() {
    els.bookmarkCount.textContent = String(state.bookmarks.size);
    els.btnBookmarksToggle.setAttribute("aria-pressed", state.onlyBookmarked ? "true" : "false");
    els.chipOnlyBookmarked.setAttribute("aria-pressed", state.onlyBookmarked ? "true" : "false");
  }

  function initMap() {
    map = L.map("map", {
      center: REGIONS.hk_all.center,
      zoom: REGIONS.hk_all.zoom,
      minZoom: 10,
      maxZoom: 19,
      zoomControl: false,
      attributionControl: false
    });

    // Primary: Hong Kong Lands Department Official Basemap + TC Labels
    const landsBase = L.tileLayer(
      "https://mapapi.geodata.gov.hk/gs/api/v1.0.0/xyz/basemap/wgs84/{z}/{x}/{y}.png",
      { minZoom: 10, maxZoom: 19, crossOrigin: true }
    );
    const landsLabels = L.tileLayer(
      "https://mapapi.geodata.gov.hk/gs/api/v1.0.0/xyz/label/hk/tc/wgs84/{z}/{x}/{y}.png",
      { minZoom: 10, maxZoom: 19, crossOrigin: true }
    );
    const landsGroup = L.layerGroup([landsBase, landsLabels]).addTo(map);

    const osmLayer = L.tileLayer(
      "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
      { minZoom: 10, maxZoom: 19 }
    );

    L.control.layers(
      { "香港地政總署地圖": landsGroup, "OpenStreetMap": osmLayer },
      null,
      { position: "topright" }
    ).addTo(map);

    clusterGroup = L.markerClusterGroup({
      maxClusterRadius: 42,
      spiderfyOnMaxZoom: true,
      showCoverageOnHover: false,
      zoomToBoundsOnClick: true,
      iconCreateFunction: function (cluster) {
        const markers = cluster.getAllChildMarkers();
        let totalVac = 0;
        let totalUnits = 0;
        let hasAvail = false;
        let hasFull = false;
        for (const m of markers) {
          const p = m.options.pinData;
          totalVac += p.vac;
          totalUnits += p.units.length;
          if (p.status === "avail" && p.vac > 0) hasAvail = true;
          else if (p.status === "full") hasFull = true;
        }
        const cls = hasAvail ? "avail" : hasFull ? "full" : "closed";
        const mainText = cls === "closed" ? "休" : String(totalVac);
        return L.divIcon({
          className: "custom-pin-wrap",
          html: `<div class="cluster-pin ${cls}"><span>${mainText}</span><span class="cluster-sub">${totalUnits}間</span></div>`,
          iconSize: [42, 42],
          iconAnchor: [21, 21]
        });
      }
    });
    map.addLayer(clusterGroup);
  }

  // Rendering
  function renderDatePills() {
    els.datePills.innerHTML = (DATA.days || []).map((md, idx) => {
      const meta = parseDayMeta(md, idx);
      const cls = [
        "date-pill",
        idx === state.dayIdx ? "active" : "",
        meta.isWeekend ? "is-weekend" : ""
      ].filter(Boolean).join(" ");
      return `<button type="button" class="${cls}" role="tab" aria-selected="${idx === state.dayIdx}" data-day-idx="${idx}">${meta.prefix}${escapeHtml(md)} <span class="date-wk">(${meta.wk})</span></button>`;
    }).join("");
  }

  function renderServiceTabs() {
    els.serviceTabs.innerHTML = SVC_TABS.map((tab) => {
      const count = DATA.units.filter((u) => servicesOf(u, tab.id).length > 0).length;
      const active = state.svc === tab.id;
      return `<button type="button" class="svc-tab ${active ? "active" : ""}" role="tab" aria-selected="${active}" data-svc="${tab.id}">
        ${escapeHtml(tab.label)}
        <span class="svc-tab-cnt">${count}間</span>
      </button>`;
    }).join("");
  }

  function renderKPIs(filtered) {
    let withVac = 0;
    let totalVac = 0;
    for (const u of filtered) {
      const dv = unitDayVacancy(u, state.svc, state.dayIdx);
      if (dv.status === "avail" && dv.total > 0) {
        withVac += 1;
        totalVac += dv.total;
      }
    }
    const dayMeta = parseDayMeta(DATA.days[state.dayIdx], state.dayIdx);
    els.kpiUnits.textContent = String(filtered.length);
    els.kpiWithVac.textContent = String(withVac);
    els.kpiVacancies.textContent = String(totalVac);
    els.kpiVacLbl.textContent = `${dayMeta.md} 總空缺`;
    els.mobileListCount.textContent = String(filtered.length);
  }

  function renderList(filtered) {
    if (filtered.length === 0) {
      els.unitList.innerHTML = `<div class="empty-state">暫時冇符合條件嘅服務單位。<br>試吓重設篩選或轉睇其他日期。</div>`;
      return;
    }

    els.unitList.innerHTML = filtered.map((u) => {
      const dv = unitDayVacancy(u, state.svc, state.dayIdx);
      const svcs = servicesOf(u, state.svc);
      const active = String(u.id) === String(state.selectedUnitId);
      const distKm = state.userLoc ? haversineKm(state.userLoc.lat, state.userLoc.lng, u.lat, u.lng) : null;
      const isFav = state.bookmarks.has(String(u.id));
      const hasSplit = unitHasGenderSplit(u, state.svc);

      // Build mini 7-day strip (combine selected services)
      const miniWeek = (DATA.days || []).map((md, dIdx) => {
        const dMeta = parseDayMeta(md, dIdx);
        const dayVac = unitDayVacancy(u, state.svc, dIdx);
        const txt = dayVac.status === "closed" ? "休" : dayVac.status === "full" ? "滿" : String(dayVac.total);
        return `<div class="mini-day ${dayVac.status} ${dIdx === state.dayIdx ? "is-selected" : ""}">
          <div>${dMeta.compactTop}</div>
          <div>${txt}</div>
        </div>`;
      }).join("");

      const tags = [];
      if (u.di) tags.push(`<span class="pill-tag">${escapeHtml(u.di)}</span>`);
      if (distKm != null) tags.push(`<span class="pill-tag pill-dist">${formatDistance(distKm)}</span>`);
      for (const sName of (u.st || []).slice(0, 1)) {
        tags.push(`<span class="pill-tag">${escapeHtml(sName)}</span>`);
      }
      if (hasSplit) {
        tags.push(`<span class="pill-tag pill-gender-warn">男女分池</span>`);
      }
      if (svcs.length > 1) {
        tags.push(`<span class="pill-tag">${svcs.map((s) => escapeHtml(s.l)).join(" · ")}</span>`);
      }

      return `<button type="button" class="unit-card ${active ? "active" : ""}" role="listitem" data-unit-id="${escapeHtml(u.id)}">
        <div class="card-top">
          <h3 class="card-title">${isFav ? "★ " : ""}${escapeHtml(u.n)}</h3>
          <div class="card-badge-group">
            <span class="status-badge ${dv.status}">${statusBadgeText(dv.status, dv.total)}</span>
          </div>
        </div>
        <div class="card-meta">${tags.join("")}</div>
        <p class="card-addr">${escapeHtml(u.a || "—")}</p>
        <div class="mini-week" aria-hidden="true">${miniWeek}</div>
      </button>`;
    }).join("");
  }

  function renderMapPins(filtered) {
    clusterGroup.clearLayers();
    markerByGroupKey.clear();

    const groups = new Map();
    for (const u of filtered) {
      const key = `${u.lat.toFixed(4)},${u.lng.toFixed(4)}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(u);
    }

    const markers = [];
    for (const [key, units] of groups.entries()) {
      const svcs = units.flatMap((u) => servicesOf(u, state.svc));
      const status = combinedDayStatus(svcs, state.dayIdx);
      let vac = 0;
      for (const s of svcs) {
        const ds = getDayState(s, state.dayIdx);
        if (ds.status === "avail") vac += ds.vac;
      }

      const isSelected = units.some((u) => String(u.id) === String(state.selectedUnitId));
      const label = status === "closed" ? "休" : String(vac);
      const multiBadge = units.length > 1 ? `<span class="pin-multi-badge">×${units.length}</span>` : "";

      const icon = L.divIcon({
        className: "custom-pin-wrap",
        html: `<div class="custom-pin ${status} ${isSelected ? "is-selected" : ""}">${label}${multiBadge}</div>`,
        iconSize: [34, 34],
        iconAnchor: [17, 17]
      });

      const marker = L.marker([units[0].lat, units[0].lng], {
        icon,
        pinData: { key, units, status, vac }
      });

      marker.on("click", () => {
        state.selectedPinGroup = units;
        state.selectedUnitId = String(units[0].id);
        renderDetail();
        refreshSelectionHighlight(filtered);
      });

      markerByGroupKey.set(key, marker);
      markers.push(marker);
    }

    clusterGroup.addLayers(markers);
  }

  function renderDetail() {
    if (!state.selectedUnitId) {
      els.detailPanel.hidden = true;
      return;
    }

    const unit = DATA.units.find((u) => String(u.id) === String(state.selectedUnitId));
    if (!unit) {
      els.detailPanel.hidden = true;
      return;
    }

    const groupUnits = state.selectedPinGroup && state.selectedPinGroup.length > 1
      ? state.selectedPinGroup
      : [unit];

    const isFav = state.bookmarks.has(String(unit.id));
    const distKm = state.userLoc ? haversineKm(state.userLoc.lat, state.userLoc.lng, unit.lat, unit.lng) : null;
    const svcs = servicesOf(unit, state.svc);
    const telHref = unit.tel ? `tel:${unit.tel.replace(/\s+/g, "")}` : "";
    const gmapsUrl = `https://www.google.com/maps/search/?api=1&query=${unit.lat},${unit.lng}`;

    // Multi-unit switcher if same coordinate hosts multiple units
    const switcherHtml = groupUnits.length > 1
      ? `<div class="multi-unit-switcher">
          <span style="font-size:0.75rem;color:var(--text-subtle);width:100%;">同址共有 ${groupUnits.length} 間服務單位：</span>
          ${groupUnits.map((gu) => `<button type="button" class="multi-unit-btn ${String(gu.id) === String(unit.id) ? "active" : ""}" data-switch-unit="${escapeHtml(gu.id)}">${escapeHtml(gu.n)}</button>`).join("")}
        </div>`
      : "";

    const badgesHtml = [
      unit.di ? `<span class="pill-tag">${escapeHtml(unit.di)}</span>` : "",
      distKm != null ? `<span class="pill-tag pill-dist">距離你 ${formatDistance(distKm)}</span>` : "",
      ...(unit.st || []).map((s) => `<span class="pill-tag">${escapeHtml(s)}</span>`),
      ...(unit.tg || []).map((t) => `<span class="pill-tag">對象：${escapeHtml(t)}</span>`)
    ].filter(Boolean).join("");

    const svcBoxesHtml = svcs.map((s) => {
      const ds = getDayState(s, state.dayIdx);
      const pool = genderPoolTag(s.cd);
      const rawDay = s && Array.isArray(s.d) ? s.d[state.dayIdx] : null;
      const genderRem = rawDay && rawDay[3] && typeof rawDay[3] === "object" ? rawDay[3] : null;
      const genderRemText = genderRem && ds.status !== "closed"
        ? `當日餘額：男 ${genderRem.M ?? 0} · 女 ${genderRem.F ?? 0}`
        : "";
      const dayMeta = parseDayMeta(DATA.days[state.dayIdx], state.dayIdx);
      const weekCells = (s.d || []).map(([md, vac, st], idx) => {
        const wMeta = parseDayMeta(md, idx);
        const cls = st === "a" ? "avail" : st === "f" ? "full" : "closed";
        const valTxt = st === "c" ? "休" : st === "f" ? "滿" : `空${vac}`;
        return `<button type="button" class="week-cell ${cls} ${idx === state.dayIdx ? "active" : ""}" data-pick-day="${idx}" title="切換至 ${escapeHtml(wMeta.shortLabel)}">
          <div>${wMeta.compactTop} ${wMeta.compactDate}</div>
          <div><strong>${valTxt}</strong></div>
        </button>`;
      }).join("");

      return `<div class="svc-detail-box">
        <div class="svc-detail-head">
          <span class="svc-detail-name">${escapeHtml(s.l)}</span>
          <span class="status-badge ${ds.status}">${escapeHtml(dayMeta.md)} ${statusBadgeText(ds.status, ds.vac)}</span>
        </div>
        <div class="svc-cap-line">
          <span>總名額 ${s.c}（${escapeHtml(formatCapDetail(s.cd))}）</span>
          ${pool ? `<span class="pill-tag ${pool.warn ? "pill-gender-warn" : ""}">${escapeHtml(pool.text)}</span>` : ""}
          ${genderRemText ? `<span class="pill-tag pill-dist">${escapeHtml(genderRemText)}</span>` : ""}
        </div>
        <div class="week-grid" aria-label="未來七日空缺">${weekCells}</div>
      </div>`;
    }).join("");

    els.detailContent.innerHTML = `
      ${switcherHtml}
      <div class="detail-header">
        <h2 class="detail-title">${escapeHtml(unit.n)}</h2>
        <button type="button" id="btn-detail-close" class="detail-close" aria-label="關閉詳情">×</button>
      </div>
      <div class="detail-badges">${badgesHtml}</div>
      <div class="detail-info-list">
        <div class="info-row"><span class="info-k">地址</span><span class="info-v">${escapeHtml(unit.a || "—")}</span></div>
        <div class="info-row"><span class="info-k">電話</span><span class="info-v">${unit.tel ? `<a href="${telHref}">${escapeHtml(unit.tel)}</a>` : "—"}</span></div>
        ${unit.fax ? `<div class="info-row"><span class="info-k">傳真</span><span class="info-v">${escapeHtml(unit.fax)}</span></div>` : ""}
        <div class="info-row"><span class="info-k">開放日子</span><span class="info-v">${escapeHtml(hoursLabel(unit.sh))}</span></div>
      </div>
      ${svcBoxesHtml}
      <div class="action-bar">
        ${unit.tel ? `<a class="act-btn act-btn-call" href="${telHref}">📞 致電查詢</a>` : `<button type="button" class="act-btn" disabled>無電話資料</button>`}
        <a class="act-btn" href="${gmapsUrl}" target="_blank" rel="noopener noreferrer">🗺 Google 導航</a>
        <button type="button" id="btn-copy-unit" class="act-btn">📋 複製資料</button>
        <button type="button" id="btn-wa-unit" class="act-btn act-btn-wa">💬 WhatsApp 分享</button>
        <button type="button" id="btn-fav-unit" class="act-btn act-btn-bookmark" aria-pressed="${isFav}" style="grid-column: span 2;">
          ${isFav ? "★ 已收藏（再撳取消）" : "☆ 加入收藏清單"}
        </button>
      </div>
    `;

    els.detailPanel.hidden = false;
  }

  function buildShareText(unit) {
    const dayMeta = parseDayMeta(DATA.days[state.dayIdx], state.dayIdx);
    const svcs = servicesOf(unit, state.svc).map((s) => {
      const ds = getDayState(s, state.dayIdx);
      return `- ${s.l}：${statusBadgeText(ds.status, ds.vac)}（名額 ${s.c}／${formatCapDetail(s.cd)}）`;
    }).join("\n");
    return [
      `【殘疾人士暫託服務資料】`,
      `單位：${unit.n}（${unit.di || ""}）`,
      `查詢日期：${dayMeta.shortLabel}`,
      svcs,
      `地址：${unit.a || "—"}`,
      `電話：${unit.tel || "—"}`,
      `資料僅供參考，請致電單位或於社署 VES (https://www.ves.swd.gov.hk/tc) 核實最新名額。`
    ].join("\n");
  }

  function refreshSelectionHighlight(filtered) {
    renderList(filtered);
    renderMapPins(filtered);
  }

  function updateAll(options = {}) {
    renderDatePills();
    renderServiceTabs();
    const filtered = computeFilteredUnits();
    renderKPIs(filtered);
    renderList(filtered);
    renderMapPins(filtered);

    const hasAnyFilter =
      state.district !== "全部地區" ||
      state.category !== "全部類別" ||
      state.search.trim() !== "" ||
      state.onlyVacant ||
      state.onlyBookmarked;
    els.btnResetFilters.hidden = !hasAnyFilter;

    if (options.fitBounds && filtered.length > 0) {
      const bounds = L.latLngBounds(filtered.map((u) => [u.lat, u.lng]));
      map.fitBounds(bounds, { padding: [45, 45], maxZoom: 15 });
    }

    if (state.selectedUnitId) {
      renderDetail();
    }
  }

  function focusUnit(unitId) {
    const unit = DATA.units.find((u) => String(u.id) === String(unitId));
    if (!unit) return;
    state.selectedUnitId = String(unit.id);
    const sameCoord = computeFilteredUnits().filter(
      (u) => u.lat.toFixed(4) === unit.lat.toFixed(4) && u.lng.toFixed(4) === unit.lng.toFixed(4)
    );
    state.selectedPinGroup = sameCoord.length > 1 ? sameCoord : [unit];

    if (window.innerWidth < 900 && state.mobileView !== "map") {
      setMobileView("map");
    }

    map.flyTo([unit.lat, unit.lng], Math.max(map.getZoom(), 15), { duration: 0.55 });
    updateAll();
  }

  function setMobileView(view) {
    state.mobileView = view;
    els.app.setAttribute("data-mobile-view", view);
    els.tabMobileMap.classList.toggle("active", view === "map");
    els.tabMobileMap.setAttribute("aria-selected", view === "map" ? "true" : "false");
    els.tabMobileList.classList.toggle("active", view === "list");
    els.tabMobileList.setAttribute("aria-selected", view === "list" ? "true" : "false");
    if (view === "map" && map) {
      setTimeout(() => map.invalidateSize(), 60);
    }
  }

  function locateMe() {
    if (!navigator.geolocation) {
      showToast("此瀏覽器不支援 GPS 定位功能。");
      return;
    }
    showToast("正在定位你的位置...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        state.userLoc = { lat, lng };
        state.sortKey = "distance";
        els.selectSort.value = "distance";

        if (userMarker) map.removeLayer(userMarker);
        userMarker = L.marker([lat, lng], {
          icon: L.divIcon({
            className: "custom-pin-wrap",
            html: `<div class="user-gps-dot" title="你的位置"></div>`,
            iconSize: [16, 16],
            iconAnchor: [8, 8]
          }),
          interactive: false
        }).addTo(map);

        map.flyTo([lat, lng], 14, { duration: 0.65 });
        updateAll();
        showToast("已按距離由近至遠排序");
      },
      () => {
        showToast("無法取得位置（未授權定位或訊號不足），可改用地區篩選。");
      },
      { enableHighAccuracy: false, timeout: 8000 }
    );
  }

  // Event Binding
  function bindEvents() {
    els.datePills.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-day-idx]");
      if (!btn) return;
      state.dayIdx = Number(btn.getAttribute("data-day-idx"));
      updateAll();
    });

    els.serviceTabs.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-svc]");
      if (!btn) return;
      state.svc = btn.getAttribute("data-svc");
      updateAll();
    });

    els.searchInput.addEventListener("input", () => {
      state.search = els.searchInput.value;
      els.btnSearchClear.hidden = state.search.length === 0;
      updateAll();
    });

    els.btnSearchClear.addEventListener("click", () => {
      state.search = "";
      els.searchInput.value = "";
      els.btnSearchClear.hidden = true;
      updateAll();
    });

    els.selectDistrict.addEventListener("change", () => {
      state.district = els.selectDistrict.value;
      updateAll({ fitBounds: state.district !== "全部地區" });
      if (state.district === "全部地區") {
        map.flyTo(REGIONS.hk_all.center, REGIONS.hk_all.zoom);
      }
    });

    els.selectCategory.addEventListener("change", () => {
      state.category = els.selectCategory.value;
      updateAll();
    });

    els.selectSort.addEventListener("change", () => {
      if (els.selectSort.value === "distance" && !state.userLoc) {
        locateMe();
        return;
      }
      state.sortKey = els.selectSort.value;
      updateAll();
    });

    els.chipOnlyVacant.addEventListener("click", () => {
      state.onlyVacant = !state.onlyVacant;
      els.chipOnlyVacant.setAttribute("aria-pressed", state.onlyVacant ? "true" : "false");
      updateAll();
    });

    const toggleBookmarkedFilter = () => {
      state.onlyBookmarked = !state.onlyBookmarked;
      updateBookmarkHeader();
      updateAll();
    };
    els.chipOnlyBookmarked.addEventListener("click", toggleBookmarkedFilter);
    els.btnBookmarksToggle.addEventListener("click", toggleBookmarkedFilter);

    els.btnResetFilters.addEventListener("click", () => {
      state.district = "全部地區";
      state.category = "全部類別";
      state.search = "";
      state.onlyVacant = false;
      state.onlyBookmarked = false;
      els.selectDistrict.value = "全部地區";
      els.selectCategory.value = "全部類別";
      els.searchInput.value = "";
      els.btnSearchClear.hidden = true;
      els.chipOnlyVacant.setAttribute("aria-pressed", "false");
      updateBookmarkHeader();
      map.flyTo(REGIONS.hk_all.center, REGIONS.hk_all.zoom);
      updateAll();
    });

    els.unitList.addEventListener("click", (e) => {
      const card = e.target.closest("[data-unit-id]");
      if (!card) return;
      focusUnit(card.getAttribute("data-unit-id"));
    });

    // Map floating controls
    document.querySelectorAll("[data-region]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const r = REGIONS[btn.getAttribute("data-region")];
        if (r) map.flyTo(r.center, r.zoom, { duration: 0.55 });
      });
    });

    els.btnLocateMe.addEventListener("click", locateMe);
    els.btnZoomIn.addEventListener("click", () => map.zoomIn());
    els.btnZoomOut.addEventListener("click", () => map.zoomOut());
    els.btnZoomReset.addEventListener("click", () => map.flyTo(REGIONS.hk_all.center, REGIONS.hk_all.zoom));

    // Detail panel interactions
    els.detailContent.addEventListener("click", (e) => {
      if (e.target.closest("#btn-detail-close")) {
        state.selectedUnitId = null;
        state.selectedPinGroup = null;
        els.detailPanel.hidden = true;
        updateAll();
        return;
      }

      const swBtn = e.target.closest("[data-switch-unit]");
      if (swBtn) {
        state.selectedUnitId = swBtn.getAttribute("data-switch-unit");
        updateAll();
        return;
      }

      const dayBtn = e.target.closest("[data-pick-day]");
      if (dayBtn) {
        state.dayIdx = Number(dayBtn.getAttribute("data-pick-day"));
        updateAll();
        return;
      }

      const unit = DATA.units.find((u) => String(u.id) === String(state.selectedUnitId));
      if (!unit) return;

      if (e.target.closest("#btn-copy-unit")) {
        const text = buildShareText(unit);
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(
            () => showToast("已複製單位資料到剪貼簿"),
            () => showToast("複製失敗，請手動選取文字")
          );
        } else {
          showToast("此瀏覽器不支援一鍵複製");
        }
        return;
      }

      if (e.target.closest("#btn-wa-unit")) {
        const url = `https://wa.me/?text=${encodeURIComponent(buildShareText(unit))}`;
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }

      if (e.target.closest("#btn-fav-unit")) {
        const idStr = String(unit.id);
        if (state.bookmarks.has(idStr)) {
          state.bookmarks.delete(idStr);
          showToast("已從收藏清單移除");
        } else {
          state.bookmarks.add(idStr);
          showToast("已加入收藏清單");
        }
        saveBookmarks();
        updateBookmarkHeader();
        updateAll();
      }
    });

    // Header actions
    if (els.btnRefreshData) {
      els.btnRefreshData.addEventListener("click", () => fetchLatestLiveData(true));
    }

    els.btnFontToggle.addEventListener("click", () => {
      state.fontLarge = !state.fontLarge;
      localStorage.setItem(LS_FONT_LARGE, state.fontLarge ? "1" : "0");
      applyFontScale();
    });

    els.btnStaleDismiss.addEventListener("click", () => {
      els.staleBanner.hidden = true;
    });

    // Guide modal
    const openGuide = () => { els.guideModal.hidden = false; };
    const closeGuide = () => { els.guideModal.hidden = true; };
    els.btnGuideOpen.addEventListener("click", openGuide);
    els.btnGuideClose.addEventListener("click", closeGuide);
    els.btnGuideOk.addEventListener("click", closeGuide);
    els.guideModal.addEventListener("click", (e) => {
      if (e.target === els.guideModal) closeGuide();
    });

    // Mobile view switch
    els.tabMobileMap.addEventListener("click", () => setMobileView("map"));
    els.tabMobileList.addEventListener("click", () => setMobileView("list"));
    window.addEventListener("resize", () => {
      if (map) map.invalidateSize();
    });
  }

  // Boot
  els.app.setAttribute("data-mobile-view", state.mobileView);
  initDropdowns();
  initHeaderAndStale();
  initMap();
  bindEvents();
  updateAll();

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }

  fetchLatestLiveData(false);
  setInterval(() => fetchLatestLiveData(false), 15 * 60 * 1000);
})();
