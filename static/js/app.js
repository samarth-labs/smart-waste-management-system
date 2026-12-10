(() => {
  'use strict';

  const ZONES = [
    'Panchavati', 'Satpur Industrial', 'CIDCO', 'Ambad',
    'Nashik Road', 'Gangapur Road', 'College Road', 'Deolali',
    'Pathardi', 'Mumbai Naka'
  ];

  const state = {
    user: null,
    activeView: 'dashboard',
    overview: null,
    trendPeriod: 'daily',
    alertFilter: 'all',
    charts: {},
    map: null,
    mapLayers: null,
    routeLayers: null,
    showRoutes: true,
    pickerMap: null,
    refs: { bins: [], routes: [], vehicles: [], users: [] },
    filters: {
      bins: { search: '', zone: '', status: '', waste_type: '', sort_by: 'bin_code', sort_dir: 'asc' },
      collections: { search: '', zone: '', status: '', waste_type: '' },
      routes: { search: '', zone: '', status: '' },
      recycling: { search: '', zone: '', status: '' },
      processing: { search: '', zone: '', status: '' },
      vehicles: { search: '', zone: '', status: '' },
      alerts: { alert_type: '', status: '' },
      complaints: { search: '', status: '', priority: '', zone: '' },
      users: { search: '' },
    },
  };

  /* ---------------- UTILITIES ---------------- */
  function esc(val) {
    if (val === null || val === undefined) return '';
    return String(val)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg, type = 'info') {
    const box = document.getElementById('tBox');
    const el = document.createElement('div');
    const colors = {
      ok: 'border-l-emerald-500',
      err: 'border-l-rose-500',
      info: 'border-l-blue-500',
      warn: 'border-l-amber-500',
    };
    const icons = {
      ok: 'fa-circle-check text-emerald-400',
      err: 'fa-circle-xmark text-rose-400',
      info: 'fa-circle-info text-blue-400',
      warn: 'fa-triangle-exclamation text-amber-400',
    };
    el.className = `t-in pointer-events-auto bg-slate-900 text-white px-3.5 py-2.5 rounded-lg shadow-lg flex items-center gap-2 text-[11px] font-medium border-l-[3px] ${colors[type] || colors.info} max-w-xs`;
    el.innerHTML = `<i class="fa-solid ${icons[type] || icons.info} text-xs flex-shrink-0"></i><span>${esc(msg)}</span>`;
    box.appendChild(el);
    requestAnimationFrame(() => requestAnimationFrame(() => el.classList.replace('t-in', 't-show')));
    setTimeout(() => {
      el.classList.replace('t-show', 't-in');
      setTimeout(() => el.remove(), 220);
    }, 3200);
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return esc(iso);
    return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  }

  function timeAgo(iso) {
    if (!iso) return '';
    const diff = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
    if (diff < 60) return 'now';
    if (diff < 3600) return `${Math.floor(diff / 60)}m`;
    if (diff < 86400) return `${Math.floor(diff / 3600)}h`;
    return `${Math.floor(diff / 86400)}d`;
  }

  function badge(label, tone = 'slate') {
    const map = {
      ok: 'bg-emerald-50 text-blue-700 status-tag st-ok',
      warn: 'bg-amber-50 text-amber-700 status-tag st-warn',
      crit: 'bg-rose-50 text-rose-700 status-tag st-crit',
      info: 'bg-blue-50 text-blue-700',
      indigo: 'bg-indigo-50 text-indigo-700',
      slate: 'bg-slate-100 text-slate-600 status-tag',
    };
    return `<span class="text-[10px] font-bold px-2 py-0.5 rounded inline-flex items-center gap-1 ${map[tone] || map.slate}">${esc(label)}</span>`;
  }

  function statusBadge(st) {
    const map = {
      active: ['Active', 'ok'],
      operational: ['Operational', 'ok'],
      completed: ['Completed', 'ok'],
      resolved: ['Resolved', 'ok'],
      en_route: ['En Route', 'ok'],
      returning: ['Returning', 'info'],
      scheduled: ['Scheduled', 'info'],
      in_progress: ['In Progress', 'info'],
      acknowledged: ['Acknowledged', 'info'],
      warning: ['Warning', 'warn'],
      pending: ['Pending', 'warn'],
      idle: ['Idle', 'slate'],
      maintenance: ['Maintenance', 'warn'],
      delayed: ['Delayed', 'crit'],
      overdue: ['Overdue', 'crit'],
      open: ['Open', 'crit'],
      inactive: ['Inactive', 'slate'],
      offline: ['Offline', 'crit'],
      rejected: ['Rejected', 'slate'],
    };
    const [lbl, tone] = map[st] || [String(st || '').replace(/_/g, ' '), 'slate'];
    return badge(lbl, tone);
  }

  function canMutate() {
    return state.user && (state.user.role === 'admin' || state.user.role === 'operator');
  }

  function isAdmin() {
    return state.user && state.user.role === 'admin';
  }

  function isCitizen() {
    return state.user && state.user.role === 'citizen';
  }

  async function api(url, options = {}) {
    const opts = {
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    };
    const res = await fetch(url, opts);
    if (res.status === 401) {
      showLogin();
      throw new Error('Session expired. Please sign in again.');
    }
    const text = await res.text();
    let data = {};
    if (text) {
      try { data = JSON.parse(text); } catch { data = { detail: text }; }
    }
    if (!res.ok) {
      const msg = Array.isArray(data.detail)
        ? data.detail.map(d => `${d.loc?.slice(-1)[0] || 'field'}: ${d.msg}`).join('; ')
        : (data.detail || data.message || `Request failed (${res.status})`);
      throw new Error(msg);
    }
    return data;
  }

  function downloadCsv(dataset) {
    window.location.href = `/api/export/${encodeURIComponent(dataset)}`;
    toast(`Downloading ${dataset} CSV...`, 'ok');
  }

  /* ---------------- MODALS & CONFIRM ---------------- */
  function closeModal(modalEl) {
    if (!modalEl) return;
    modalEl.classList.remove('on');
    if (modalEl.id === 'formModal' && state.pickerMap) {
      try { state.pickerMap.remove(); } catch {}
      state.pickerMap = null;
    }
  }

  function closeAllModals() {
    document.querySelectorAll('.mo.on').forEach(m => closeModal(m));
  }

  // Global delegated modal close so Cancel, X (.mx), and backdrop clicks always work
  document.addEventListener('click', e => {
    const closeBtn = e.target.closest('.mx, [data-close-modal]');
    if (closeBtn) {
      e.preventDefault();
      e.stopPropagation();
      const mo = closeBtn.closest('.mo');
      if (mo) closeModal(mo);
      else closeAllModals();
      return;
    }
    if (e.target.classList && e.target.classList.contains('mo')) {
      closeModal(e.target);
    }
  });

  function openConfirm(title, message, onConfirm, okLabel = 'Delete') {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmMsg').textContent = message;
    const btn = document.getElementById('confirmOkBtn');
    btn.textContent = okLabel;
    const modal = document.getElementById('confirmModal');
    const handler = async () => {
      btn.disabled = true;
      btn.textContent = 'Processing...';
      try {
        await onConfirm();
        closeModal(modal);
      } catch (err) {
        toast(err.message, 'err');
      } finally {
        btn.disabled = false;
        btn.textContent = okLabel;
      }
    };
    const clone = btn.cloneNode(true);
    btn.parentNode.replaceChild(clone, btn);
    clone.addEventListener('click', handler);
    modal.classList.add('on');
  }

  function openFormModal({ title, fields, initial = {}, submitLabel = 'Save', readOnly = false, coordPicker = false, onSubmit }) {
    const modal = document.getElementById('formModal');
    const form = document.getElementById('dynamicForm');
    const submitBtn = document.getElementById('formModalSubmit');
    document.getElementById('formModalTitle').textContent = title;
    submitBtn.style.display = readOnly ? 'none' : '';
    submitBtn.textContent = submitLabel;

    if (state.pickerMap) {
      state.pickerMap.remove();
      state.pickerMap = null;
    }

    const pickerHtml = coordPicker ? `
      <div class="mt-3 pt-3 border-t bc border-slate-100">
        <div class="flex justify-between items-center mb-1.5">
          <span class="text-[10px] font-bold text-slate-500 uppercase tracking-wider"><i class="fa-solid fa-location-dot text-blue-600 mr-1"></i>${readOnly ? 'Location on Nashik Map' : 'Click on Map to Pick Coordinates'}</span>
          <span id="pickerCoordsLbl" class="text-[10px] font-semibold text-slate-400"></span>
        </div>
        <div id="pickerMapBox" class="w-full h-44 rounded-lg border border-slate-200 overflow-hidden bg-slate-50"></div>
      </div>` : '';

    form.innerHTML = `<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">${fields.map(f => {
      const val = initial[f.name] !== undefined && initial[f.name] !== null ? initial[f.name] : (f.default ?? '');
      const span = f.full ? 'sm:col-span-2' : '';
      const req = f.required && !readOnly ? 'required' : '';
      const dis = (readOnly || f.disabled) ? 'disabled' : '';
      const label = `<label class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-1">${esc(f.label)}${f.required && !readOnly ? ' *' : ''}</label>`;

      if (f.type === 'select') {
        const opts = (f.options || []).map(o => {
          const ov = typeof o === 'object' ? o.value : o;
          const ol = typeof o === 'object' ? o.label : o;
          return `<option value="${esc(ov)}" ${String(val) === String(ov) ? 'selected' : ''}>${esc(ol)}</option>`;
        }).join('');
        return `<div class="${span}">${label}<select name="${esc(f.name)}" ${req} ${dis} class="mi w-full h-9 px-3 border border-slate-200 rounded-lg text-[12px] bg-white outline-none focus:border-blue-500">${opts}</select></div>`;
      }
      if (f.type === 'textarea') {
        return `<div class="${span}">${label}<textarea name="${esc(f.name)}" rows="3" ${req} ${dis} placeholder="${esc(f.placeholder || '')}" class="mi w-full px-3 py-2 border border-slate-200 rounded-lg text-[12px] outline-none focus:border-blue-500 resize-none">${esc(val)}</textarea></div>`;
      }
      const step = f.step ? `step="${f.step}"` : '';
      const min = f.min !== undefined ? `min="${f.min}"` : '';
      const max = f.max !== undefined ? `max="${f.max}"` : '';
      return `<div class="${span}">${label}<input type="${f.type || 'text'}" name="${esc(f.name)}" value="${esc(val)}" ${req} ${dis} ${step} ${min} ${max} placeholder="${esc(f.placeholder || '')}" class="mi w-full h-9 px-3 border border-slate-200 rounded-lg text-[12px] outline-none focus:border-blue-500"></div>`;
    }).join('')}</div>${pickerHtml}`;

    const freshForm = form.cloneNode(true);
    form.parentNode.replaceChild(freshForm, form);

    if (coordPicker) {
      setTimeout(() => {
        const box = document.getElementById('pickerMapBox');
        if (!box) return;
        const latInput = freshForm.querySelector('input[name="latitude"]');
        const lngInput = freshForm.querySelector('input[name="longitude"]');
        const startLat = parseFloat(latInput?.value) || 19.9975;
        const startLng = parseFloat(lngInput?.value) || 73.7898;
        const pm = L.map(box, {
          center: [startLat, startLng],
          zoom: latInput?.value ? 14 : 12,
          layers: [L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 })],
        });
        state.pickerMap = pm;
        let pin = (latInput?.value && lngInput?.value) ? L.marker([startLat, startLng]).addTo(pm) : null;
        const lbl = document.getElementById('pickerCoordsLbl');
        if (pin && lbl) lbl.textContent = `${startLat.toFixed(4)}, ${startLng.toFixed(4)}`;

        if (!readOnly) {
          pm.on('click', ev => {
            const lat = Number(ev.latlng.lat.toFixed(5));
            const lng = Number(ev.latlng.lng.toFixed(5));
            if (latInput) latInput.value = lat;
            if (lngInput) lngInput.value = lng;
            if (lbl) lbl.textContent = `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
            if (pin) pin.setLatLng([lat, lng]);
            else pin = L.marker([lat, lng]).addTo(pm);
          });
        }
        setTimeout(() => pm.invalidateSize(), 150);
      }, 60);
    }

    if (!readOnly && onSubmit) {
      freshForm.addEventListener('submit', async e => {
        e.preventDefault();
        const fd = new FormData(freshForm);
        const payload = {};
        for (const f of fields) {
          if (f.disabled) continue;
          let v = fd.get(f.name);
          if (f.type === 'number') {
            v = v === '' ? null : Number(v);
          } else {
            v = v === null ? '' : String(v).trim();
            if (f.nullable && v === '') v = null;
          }
          if (f.omitIfEmpty && (v === '' || v === null)) continue;
          payload[f.name] = v;
        }
        submitBtn.disabled = true;
        const prevTxt = submitBtn.textContent;
        submitBtn.textContent = 'Saving...';
        try {
          await onSubmit(payload);
          closeModal(modal);
        } catch (err) {
          toast(err.message, 'err');
        } finally {
          submitBtn.disabled = false;
          submitBtn.textContent = prevTxt;
        }
      });
    }
    modal.classList.add('on');
  }

  /* ---------------- AUTHENTICATION ---------------- */
  function showLogin() {
    document.getElementById('loginScreen').classList.remove('hidden');
  }

  function hideLogin() {
    document.getElementById('loginScreen').classList.add('hidden');
  }

  function applyUserChrome() {
    if (!state.user) return;
    const initials = (state.user.full_name || state.user.username || 'AD')
      .split(/\s+/).slice(0, 2).map(w => w[0]?.toUpperCase() || '').join('');
    document.getElementById('userAvatar').textContent = initials || 'AD';
    document.getElementById('userDisplayName').textContent = state.user.full_name || state.user.username;
    document.getElementById('userDisplayRole').textContent = state.user.role;

    const citizenMode = isCitizen();
    const citizenAllowed = new Set(['citizen', 'complaints']);
    document.querySelectorAll('.sb-item').forEach(el => {
      const p = el.dataset.p;
      if (citizenMode) {
        el.style.display = citizenAllowed.has(p) ? '' : 'none';
      } else {
        if (p === 'citizen') el.style.display = 'none';
        else if (p === 'users') el.style.display = isAdmin() ? '' : 'none';
        else el.style.display = '';
      }
    });
    document.querySelectorAll('.sb-sec').forEach((sec, idx) => {
      sec.style.display = citizenMode && idx > 0 ? 'none' : '';
    });
    const goalBox = document.querySelector('.sb-goal');
    if (goalBox) goalBox.style.display = citizenMode ? 'none' : '';
    const goSettings = document.getElementById('goSettingsBtn');
    if (goSettings) goSettings.style.display = citizenMode ? 'none' : '';
    const nBtnEl = document.getElementById('nBtn');
    if (nBtnEl) nBtnEl.style.display = citizenMode ? 'none' : '';
    const sWrap = document.getElementById('sIn')?.closest('.relative');
    if (sWrap) sWrap.style.display = citizenMode ? 'none' : '';
  }

  async function checkSession() {
    try {
      const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
      const data = await res.json();
      if (data.authenticated && data.user) {
        state.user = data.user;
        hideLogin();
        applyUserChrome();
        await initAfterAuth();
      } else {
        showLogin();
      }
    } catch {
      showLogin();
    }
  }

  document.getElementById('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    const errBox = document.getElementById('loginErr');
    const errTxt = document.getElementById('loginErrTxt');
    const btn = document.getElementById('loginBtn');
    errBox.classList.add('hidden');
    btn.disabled = true;
    btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Signing in...</span>';
    try {
      const username = document.getElementById('loginUser').value.trim();
      const password = document.getElementById('loginPass').value;
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username, password }),
      });
      state.user = data.user;
      document.getElementById('loginPass').value = '';
      hideLogin();
      applyUserChrome();
      toast(`Welcome back, ${state.user.full_name}`, 'ok');
      await initAfterAuth();
    } catch (err) {
      errTxt.textContent = err.message;
      errBox.classList.remove('hidden');
    } finally {
      btn.disabled = false;
      btn.innerHTML = '<span>Sign In to Dashboard</span><i class="fa-solid fa-arrow-right text-xs"></i>';
    }
  });

  document.getElementById('logoutBtn').addEventListener('click', async () => {
    document.getElementById('userDropdown').classList.remove('open');
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {}
    state.user = null;
    showLogin();
    toast('Signed out', 'info');
  });

  /* ---------------- NAVIGATION & SHELL ---------------- */
  function navigateTo(view) {
    state.activeView = view;
    document.querySelectorAll('.view-pane').forEach(p => p.classList.remove('active'));
    const target = document.getElementById(`view-${view}`);
    if (target) target.classList.add('active');

    document.querySelectorAll('.sb-item').forEach(item => {
      if (item.dataset.p === view) {
        item.className = 'sb-item flex items-center gap-3 px-3 py-2 bg-gradient-to-r from-blue-600 to-indigo-600 text-white rounded-lg text-[12.5px] font-semibold shadow-sm shadow-blue-600/20 transition-all relative';
      } else {
        item.className = 'sb-item flex items-center gap-3 px-3 py-2 text-slate-400 hover:text-slate-100 hover:bg-white/5 rounded-lg text-[12.5px] font-medium transition-colors relative';
      }
    });

    if (window.innerWidth <= 768) {
      document.getElementById('sb').classList.remove('mopen');
      document.getElementById('mobOv').classList.remove('on');
    }
    loadActiveView();
  }

  async function loadActiveView() {
    if (!state.user) return;
    try {
      switch (state.activeView) {
        case 'citizen': await loadCitizenPortal(); break;
        case 'dashboard': await loadDashboard(); break;
        case 'bins': await loadBinsView(); break;
        case 'collections': await loadCollectionsView(); break;
        case 'routes': await loadRoutesView(); break;
        case 'recycling': await loadRecyclingView(); break;
        case 'processing': await loadProcessingView(); break;
        case 'vehicles': await loadVehiclesView(); break;
        case 'alerts': await loadAlertsView(); break;
        case 'analytics': await loadAnalyticsView(); break;
        case 'complaints': await loadComplaintsView(); break;
        case 'users': await loadUsersView(); break;
        case 'settings': await loadSettingsView(); break;
      }
      await refreshNotifications();
    } catch (err) {
      toast(err.message, 'err');
    }
  }

  async function loadRefs() {
    try {
      const [b, r, v] = await Promise.all([
        api('/api/bins'),
        api('/api/routes'),
        api('/api/vehicles'),
      ]);
      state.refs.bins = b.items || [];
      state.refs.routes = r.items || [];
      state.refs.vehicles = v.items || [];
    } catch {}
  }

  async function initAfterAuth() {
    if (isCitizen()) {
      await navigateTo('citizen');
      return;
    }
    await loadRefs();
    await navigateTo('dashboard');
  }

  /* ---------------- CITIZEN PORTAL VIEW ---------------- */
  async function loadCitizenPortal() {
    const data = await api('/api/citizen/overview');
    const sum = data.summary || { total: 0, open: 0, in_progress: 0, resolved: 0 };
    const reports = data.complaints || [];
    const bins = data.bins || [];
    const rcs = data.recycling_centers || [];
    const routes = data.routes || [];

    if (!state.citPortal) {
      state.citPortal = {
        zone: state.user?.zone && ZONES.includes(state.user.zone) ? state.user.zone : 'ALL',
        wasteType: 'ALL',
        ticketStatus: 'ALL',
        segTab: 'organic',
      };
    }
    const cp = state.citPortal;

    const zoneBins = cp.zone === 'ALL' ? bins : bins.filter(b => b.zone === cp.zone);
    const filteredBins = cp.wasteType === 'ALL' ? zoneBins : zoneBins.filter(b => b.waste_type === cp.wasteType);
    const zoneRoutes = cp.zone === 'ALL' ? routes : routes.filter(r => r.zone === cp.zone);
    const zoneRcs = cp.zone === 'ALL' ? rcs : rcs.filter(r => r.zone === cp.zone);
    const filteredReports = cp.ticketStatus === 'ALL' ? reports : reports.filter(r => r.status === cp.ticketStatus);
    const availableBins = zoneBins.filter(b => b.fill_level < 65).length;

    const segGuides = {
      organic: {
        title: 'Wet / Organic Waste (Green Bin)',
        color: 'emerald',
        items: ['Kitchen vegetable & fruit peels', 'Cooked food leftovers & tea leaves', 'Garden leaves, flowers & puja nirmalya', 'Eggshells & coffee grounds'],
        tip: 'Sent to Nashik Khat Prakalp Composting & Ambad Biomethanation plants.',
      },
      recyclable: {
        title: 'Dry / Recyclable Waste (Blue Bin)',
        color: 'blue',
        items: ['Clean plastic bottles, milk pouches & containers', 'Cardboard boxes, newspapers & office paper', 'Glass jars, tin cans & aluminum foil', 'Clean packaging & tetra packs'],
        tip: 'Keep dry and unsoiled before dropping at your nearest MRF Recycling Center.',
      },
      hazardous: {
        title: 'Domestic Hazardous & E-Waste (Red/Special)',
        color: 'rose',
        items: ['Expired medicines, syringes & sanitary waste', 'Batteries, CFL bulbs & old electronics', 'Paint tins, pesticide bottles & solvents', 'Broken glass wrapped safely in newspaper'],
        tip: 'Never mix with wet waste. Hand over separately to NMC hazmat collection.',
      },
    };
    const activeGuide = segGuides[cp.segTab] || segGuides.organic;

    const el = document.getElementById('view-citizen');
    el.innerHTML = `
      <!-- Citizen Portal Executive Header with Ward Selector -->
      <div class="cd sw-card bg-white rounded-2xl p-5 border border-slate-200/80 flex flex-col lg:flex-row lg:items-center justify-between gap-4 relative overflow-hidden">
        <div class="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 via-teal-500 to-sky-500"></div>
        <div>
          <div class="flex flex-wrap items-center gap-2 mb-1.5">
            <span class="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200/70">
              <span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Nashik Citizen Portal
            </span>
            <span class="text-[11px] ts text-slate-500">Home Ward: <b class="tm text-slate-700">${esc(state.user.zone)}</b></span>
          </div>
          <h2 class="text-xl sm:text-[22px] font-extrabold tracking-tight tm text-slate-900">Welcome, ${esc(state.user.full_name)}</h2>
          <p class="text-[12px] ts text-slate-500 mt-0.5">Find nearby smart bins, check ward garbage pickup schedules, recycling drop-offs, and track your reports.</p>
        </div>
        <div class="flex flex-wrap items-center gap-2.5">
          <div class="relative">
            <i class="fa-solid fa-location-dot text-emerald-600 text-[11px] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"></i>
            <select id="citZoneSelect" class="ib h-10 pl-8 pr-3 bg-slate-50 border border-slate-200 tm text-slate-800 rounded-xl text-[12px] font-semibold outline-none focus:border-emerald-500 cursor-pointer">
              <option value="ALL" ${cp.zone === 'ALL' ? 'selected' : ''}>All Nashik Zones</option>
              ${ZONES.map(z => `<option value="${esc(z)}" ${cp.zone === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}
            </select>
          </div>
          <button id="citNewComplaintBtn" class="h-10 px-4 bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-700 hover:to-teal-700 text-white font-bold text-[12px] rounded-xl shadow-sm shadow-emerald-600/25 cursor-pointer flex items-center gap-2 transition-all">
            <i class="fa-solid fa-plus text-[11px]"></i>Report Waste Issue
          </button>
        </div>
      </div>

      <!-- 4 Citizen KPI Cards -->
      <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80 hover:shadow-md hover:-translate-y-0.5 transition-all relative overflow-hidden">
          <div class="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-emerald-500 to-teal-500"></div>
          <div class="flex justify-between items-start">
            <div>
              <p class="text-[10px] font-bold tmu text-slate-400 uppercase tracking-wider">Bins in ${esc(cp.zone === 'ALL' ? 'Nashik' : cp.zone)}</p>
              <p class="text-2xl font-extrabold tm text-slate-900 mt-1.5 tabular-nums">${zoneBins.length}</p>
            </div>
            <div class="w-10 h-10 bg-emerald-50 text-emerald-600 ring-1 ring-emerald-100 rounded-xl flex items-center justify-center text-sm"><i class="fa-solid fa-dumpster"></i></div>
          </div>
          <p class="text-[11px] font-semibold text-emerald-600 mt-3 pt-2.5 border-t bc border-slate-100">${availableBins} bins ready for drop-off</p>
        </div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80 hover:shadow-md hover:-translate-y-0.5 transition-all relative overflow-hidden">
          <div class="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-blue-500 to-indigo-500"></div>
          <div class="flex justify-between items-start">
            <div>
              <p class="text-[10px] font-bold tmu text-slate-400 uppercase tracking-wider">Pickup Routes</p>
              <p class="text-2xl font-extrabold tm text-slate-900 mt-1.5 tabular-nums">${zoneRoutes.length}</p>
            </div>
            <div class="w-10 h-10 bg-blue-50 text-blue-600 ring-1 ring-blue-100 rounded-xl flex items-center justify-center text-sm"><i class="fa-solid fa-truck-fast"></i></div>
          </div>
          <p class="text-[11px] ts text-slate-500 mt-3 pt-2.5 border-t bc border-slate-100">Scheduled &amp; active in ward</p>
        </div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80 hover:shadow-md hover:-translate-y-0.5 transition-all relative overflow-hidden">
          <div class="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-amber-500 to-orange-500"></div>
          <div class="flex justify-between items-start">
            <div>
              <p class="text-[10px] font-bold tmu text-slate-400 uppercase tracking-wider">My Open Tickets</p>
              <p class="text-2xl font-extrabold tm text-slate-900 mt-1.5 tabular-nums">${sum.open + sum.in_progress}</p>
            </div>
            <div class="w-10 h-10 bg-amber-50 text-amber-600 ring-1 ring-amber-100 rounded-xl flex items-center justify-center text-sm"><i class="fa-solid fa-clipboard-list"></i></div>
          </div>
          <p class="text-[11px] ts text-slate-500 mt-3 pt-2.5 border-t bc border-slate-100">${sum.total} total submitted by you</p>
        </div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80 hover:shadow-md hover:-translate-y-0.5 transition-all relative overflow-hidden">
          <div class="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-indigo-500 to-violet-500"></div>
          <div class="flex justify-between items-start">
            <div>
              <p class="text-[10px] font-bold tmu text-slate-400 uppercase tracking-wider">Resolved Issues</p>
              <p class="text-2xl font-extrabold tm text-slate-900 mt-1.5 tabular-nums">${sum.resolved}</p>
            </div>
            <div class="w-10 h-10 bg-indigo-50 text-indigo-600 ring-1 ring-indigo-100 rounded-xl flex items-center justify-center text-sm"><i class="fa-solid fa-circle-check"></i></div>
          </div>
          <p class="text-[11px] text-indigo-600 font-semibold mt-3 pt-2.5 border-t bc border-slate-100">Verified NMC completions</p>
        </div>
      </div>

      <!-- Interactive Map + Nearby Bins Finder -->
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <div class="lg:col-span-7 cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden flex flex-col h-[410px]">
          <div class="px-4 py-3 border-b bc border-slate-100 flex flex-wrap justify-between items-center gap-2">
            <span class="text-[13px] font-bold tm text-slate-800"><i class="fa-solid fa-map-location-dot text-emerald-600 mr-1.5"></i>Nashik Bin &amp; Recycling Locator</span>
            <div class="flex items-center gap-2 text-[9.5px] font-semibold text-slate-400">
              <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-emerald-500"></span>Available</span>
              <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-amber-500"></span>Medium</span>
              <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-full bg-rose-500"></span>Full</span>
              <span class="flex items-center gap-1"><span class="w-2 h-2 rounded-sm bg-indigo-500"></span>Recycling</span>
            </div>
          </div>
          <div id="citizenMapBox" class="flex-1 bg-slate-50"></div>
        </div>

        <div class="lg:col-span-5 cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden flex flex-col h-[410px]">
          <div class="px-4 py-3 border-b bc border-slate-100 space-y-2">
            <div class="flex justify-between items-center">
              <span class="text-[13px] font-bold tm text-slate-800">Nearby Smart Bins (${filteredBins.length})</span>
              <span class="text-[10px] text-slate-400 font-semibold">${esc(cp.zone === 'ALL' ? 'All Zones' : cp.zone)}</span>
            </div>
            <div class="flex flex-wrap gap-1">
              ${['ALL', 'Organic', 'Recyclable', 'General', 'Hazardous'].map(wt => `
                <button class="cit-wt px-2 py-0.5 rounded-md text-[10px] font-bold cursor-pointer ${cp.wasteType === wt ? 'bg-emerald-600 text-white' : 'bg-slate-100 text-slate-500 hover:bg-slate-200'}" data-wt="${wt}">${wt === 'ALL' ? 'All Types' : wt}</button>
              `).join('')}
            </div>
          </div>
          <div class="flex-1 overflow-y-auto csb divide-y bc divide-slate-100">
            ${filteredBins.length ? filteredBins.map(b => {
              const bar = b.fill_level >= 85 ? 'bg-rose-500' : b.fill_level >= 65 ? 'bg-amber-500' : 'bg-emerald-500';
              return `<div class="p-3 flex items-center justify-between gap-2 hover:bg-slate-50/70">
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5">
                    <span class="font-bold text-[12px] tm text-slate-800">${esc(b.bin_code)}</span>
                    ${badge(b.waste_type, b.waste_type === 'Hazardous' ? 'crit' : b.waste_type === 'Organic' ? 'ok' : 'info')}
                  </div>
                  <p class="text-[10.5px] ts text-slate-500 truncate mt-0.5">${esc(b.location)}, ${esc(b.zone)}</p>
                  <div class="flex items-center gap-2 mt-1.5">
                    <div class="w-20 pb bg-slate-100 h-1.5 rounded-full"><div class="${bar} h-full rounded-full" style="width:${b.fill_level}%"></div></div>
                    <span class="text-[10px] font-bold tm">${b.fill_level}% full</span>
                  </div>
                </div>
                <div class="flex items-center gap-1 flex-shrink-0">
                  <button class="cit-bin-loc px-2 py-1 text-[10px] font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-lg cursor-pointer" data-lat="${b.latitude}" data-lng="${b.longitude}" data-lbl="${esc(b.bin_code + ' - ' + b.location)}" title="Show on map"><i class="fa-solid fa-location-crosshairs"></i></button>
                  <button class="cit-bin-rep px-2 py-1 text-[10px] font-bold bg-rose-50 hover:bg-rose-100 text-rose-700 rounded-lg cursor-pointer" data-id="${b.id}">Report</button>
                </div>
              </div>`;
            }).join('') : `<div class="p-8 text-center text-slate-400 text-[12px]">No active bins match this zone &amp; type filter.</div>`}
          </div>
        </div>
      </div>

      <!-- Pickup Schedule + Recycling Drop-Offs + Waste Segregation Guide -->
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <!-- Ward Pickup Schedule -->
        <div class="cd bg-white rounded-2xl border border-slate-200/80 overflow-hidden flex flex-col">
          <div class="px-4 py-3 border-b bc border-slate-100 flex justify-between items-center">
            <span class="text-[13px] font-bold tm text-slate-800"><i class="fa-solid fa-truck-fast text-blue-600 mr-1.5"></i>Ward Pickup Schedule</span>
            <span class="text-[10px] text-slate-400 font-semibold">${zoneRoutes.length} routes</span>
          </div>
          <div class="p-3 space-y-2.5 max-h-64 overflow-y-auto csb">
            ${zoneRoutes.length ? zoneRoutes.map(rt => `
              <div class="p-2.5 rounded-xl bg-slate-50/80 border border-slate-100 flex justify-between items-start gap-2">
                <div class="min-w-0">
                  <p class="text-[12px] font-bold tm text-slate-800 truncate">${esc(rt.route_code)} — ${esc(rt.name)}</p>
                  <p class="text-[10.5px] ts text-slate-500 mt-0.5">${esc(rt.zone)} • ${rt.stops_count} stops ${rt.vehicle_code ? '• Truck ' + esc(rt.vehicle_code) : ''}</p>
                  <p class="text-[10px] text-slate-400 mt-0.5"><i class="fa-regular fa-clock mr-1"></i>${fmtDate(rt.scheduled_time)}</p>
                </div>
                ${statusBadge(rt.status)}
              </div>
            `).join('') : '<p class="text-center text-slate-400 text-[11.5px] py-6">No routes scheduled for this zone. Switch to All Zones to view city routes.</p>'}
          </div>
        </div>

        <!-- Recycling Drop-Off Centers -->
        <div class="cd bg-white rounded-2xl border border-slate-200/80 overflow-hidden flex flex-col">
          <div class="px-4 py-3 border-b bc border-slate-100 flex justify-between items-center">
            <span class="text-[13px] font-bold tm text-slate-800"><i class="fa-solid fa-recycle text-indigo-600 mr-1.5"></i>Recycling Drop-Off Hubs</span>
            <span class="text-[10px] text-slate-400 font-semibold">${(zoneRcs.length ? zoneRcs : rcs).length} hubs</span>
          </div>
          <div class="p-3 space-y-2.5 max-h-64 overflow-y-auto csb">
            ${(zoneRcs.length ? zoneRcs : rcs).map(rc => `
              <div class="p-2.5 rounded-xl bg-slate-50/80 border border-slate-100 flex justify-between items-center gap-2">
                <div class="min-w-0">
                  <p class="text-[12px] font-bold tm text-slate-800 truncate">${esc(rc.name)}</p>
                  <p class="text-[10.5px] ts text-slate-500 truncate">${esc(rc.address)}</p>
                  <p class="text-[10px] text-indigo-600 font-semibold mt-0.5">Load: ${rc.used_tons_day}/${rc.capacity_tons_day} T/day</p>
                </div>
                <button class="cit-bin-loc px-2.5 py-1.5 text-[10px] font-bold bg-indigo-50 hover:bg-indigo-100 text-indigo-700 rounded-lg cursor-pointer flex-shrink-0" data-lat="${rc.latitude}" data-lng="${rc.longitude}" data-lbl="${esc(rc.name)}">Map</button>
              </div>
            `).join('')}
          </div>
        </div>

        <!-- Interactive Waste Segregation Guide -->
        <div class="cd bg-white rounded-2xl border border-slate-200/80 p-4 flex flex-col">
          <div class="flex justify-between items-center mb-2.5">
            <span class="text-[13px] font-bold tm text-slate-800"><i class="fa-solid fa-book-open text-emerald-600 mr-1.5"></i>Segregation Guide</span>
          </div>
          <div class="grid grid-cols-3 gap-1 bg-slate-100 p-1 rounded-xl mb-3">
            <button class="cit-seg py-1.5 rounded-lg text-[10.5px] font-bold cursor-pointer ${cp.segTab === 'organic' ? 'bg-white text-emerald-700 shadow-sm' : 'text-slate-500'}" data-seg="organic">Wet Waste</button>
            <button class="cit-seg py-1.5 rounded-lg text-[10.5px] font-bold cursor-pointer ${cp.segTab === 'recyclable' ? 'bg-white text-blue-700 shadow-sm' : 'text-slate-500'}" data-seg="recyclable">Dry / Recycle</button>
            <button class="cit-seg py-1.5 rounded-lg text-[10.5px] font-bold cursor-pointer ${cp.segTab === 'hazardous' ? 'bg-white text-rose-700 shadow-sm' : 'text-slate-500'}" data-seg="hazardous">Hazardous</button>
          </div>
          <p class="text-[12px] font-bold tm text-slate-800 mb-1.5">${esc(activeGuide.title)}</p>
          <ul class="space-y-1 text-[11px] ts text-slate-600 flex-1">
            ${activeGuide.items.map(it => `<li class="flex items-start gap-1.5"><i class="fa-solid fa-check text-emerald-500 text-[10px] mt-1"></i><span>${esc(it)}</span></li>`).join('')}
          </ul>
          <p class="text-[10.5px] bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-2 text-slate-500 mt-3"><i class="fa-solid fa-circle-info text-blue-500 mr-1"></i>${esc(activeGuide.tip)}</p>
        </div>
      </div>

      <!-- My Complaints Tracker -->
      <div class="cd bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="px-4 py-3 border-b bc border-slate-100 flex flex-wrap justify-between items-center gap-2">
          <div class="flex items-center gap-2">
            <span class="text-[13px] font-bold tm text-slate-800">My Waste Complaints</span>
            <div class="flex gap-1">
              ${['ALL', 'open', 'in_progress', 'resolved'].map(st => `
                <button class="cit-ts px-2 py-0.5 rounded text-[10px] font-bold cursor-pointer ${cp.ticketStatus === st ? 'bg-blue-600 text-white' : 'bg-slate-100 text-slate-500'}" data-st="${st}">${st === 'ALL' ? 'All' : st.replace('_', ' ')}</button>
              `).join('')}
            </div>
          </div>
          <button id="citAllTicketsBtn" class="text-[11px] font-semibold text-blue-600 hover:underline cursor-pointer">Open Full Ticket History</button>
        </div>
        <div class="divide-y bc divide-slate-100">
          ${filteredReports.length ? filteredReports.map(r => `
            <div class="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50/60 transition-colors">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2 mb-1">
                  <span class="font-bold text-[12px] tm text-slate-800">${esc(r.ticket_code)}</span>
                  <span class="text-[11px] font-semibold text-slate-700">${esc(r.category)}</span>
                  ${statusBadge(r.status)}
                  ${badge(r.priority, r.priority === 'Urgent' ? 'crit' : r.priority === 'High' ? 'warn' : 'slate')}
                </div>
                <p class="text-[11px] ts text-slate-500">${esc(r.location)}, ${esc(r.zone)} • ${fmtDate(r.created_at)}</p>
                <p class="text-[11.5px] ts text-slate-600 mt-1">${esc(r.description)}</p>
                ${r.resolution_notes ? `<p class="text-[11px] text-emerald-700 bg-emerald-50 rounded-lg px-2.5 py-1.5 mt-2 inline-block"><i class="fa-solid fa-circle-check mr-1"></i><b>NMC Update:</b> ${esc(r.resolution_notes)}</p>` : ''}
              </div>
            </div>
          `).join('') : `<div class="p-8 text-center text-slate-400">
            <i class="fa-regular fa-clipboard text-2xl mb-2"></i>
            <p class="text-[12px] font-semibold">No complaints in this view</p>
            <p class="text-[11px] mt-0.5">Click "Report Waste Issue" or click Report on any bin above.</p>
          </div>`}
        </div>
      </div>
    `;

    el.querySelector('#citZoneSelect').addEventListener('change', e => { cp.zone = e.target.value; loadCitizenPortal(); });
    el.querySelectorAll('.cit-wt').forEach(b => b.addEventListener('click', () => { cp.wasteType = b.dataset.wt; loadCitizenPortal(); }));
    el.querySelectorAll('.cit-seg').forEach(b => b.addEventListener('click', () => { cp.segTab = b.dataset.seg; loadCitizenPortal(); }));
    el.querySelectorAll('.cit-ts').forEach(b => b.addEventListener('click', () => { cp.ticketStatus = b.dataset.st; loadCitizenPortal(); }));
    el.querySelector('#citAllTicketsBtn').addEventListener('click', () => navigateTo('complaints'));
    el.querySelector('#citNewComplaintBtn').addEventListener('click', () => {
      openComplaintModal({ citizen_name: state.user.full_name, zone: cp.zone === 'ALL' ? (state.user.zone || 'Panchavati') : cp.zone, category: 'Overflowing Bin', priority: 'Medium' });
    });

    el.querySelectorAll('.cit-bin-rep').forEach(btn => btn.addEventListener('click', () => {
      const b = bins.find(x => x.id === +btn.dataset.id);
      if (b) {
        openComplaintModal({
          citizen_name: state.user.full_name,
          zone: b.zone,
          location: b.location,
          bin_id: b.id,
          category: b.fill_level >= 85 ? 'Overflowing Bin' : 'Damaged Bin',
          priority: b.fill_level >= 85 ? 'High' : 'Medium',
        });
      }
    }));

    window._citReportBin = binId => {
      const b = bins.find(x => x.id === binId);
      if (b) {
        openComplaintModal({
          citizen_name: state.user.full_name,
          zone: b.zone,
          location: b.location,
          bin_id: b.id,
          category: b.fill_level >= 85 ? 'Overflowing Bin' : 'Damaged Bin',
          priority: b.fill_level >= 85 ? 'High' : 'Medium',
        });
      }
    };

    setTimeout(() => {
      const box = document.getElementById('citizenMapBox');
      if (!box) return;
      if (state.citizenMap) {
        state.citizenMap.remove();
        state.citizenMap = null;
      }
      const street = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 });
      const sat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{x}/{y}', { maxZoom: 19 });
      const cm = L.map(box, { center: [19.9975, 73.7898], zoom: 12, layers: [street] });
      L.control.layers({ 'Street Map': street, 'Satellite': sat }, null, { position: 'topright', collapsed: true }).addTo(cm);
      state.citizenMap = cm;

      const mapBins = filteredBins.length ? filteredBins : bins;
      mapBins.forEach(b => {
        const cls = b.fill_level >= 85 ? 's-crit' : b.fill_level >= 65 ? 's-warn' : 's-ok';
        const ic = L.divIcon({ className: '', html: `<div class="mk ${cls}" style="width:12px;height:12px"></div>`, iconSize: [12, 12], iconAnchor: [6, 6] });
        L.marker([b.latitude, b.longitude], { icon: ic }).addTo(cm).bindPopup(`
          <div style="font-family:Inter,sans-serif;min-width:155px">
            <p style="font-size:12px;font-weight:700;margin:0 0 2px;color:#0f172a">${esc(b.bin_code)} (${esc(b.waste_type)})</p>
            <p style="font-size:10px;color:#64748b;margin:0 0 6px">${esc(b.location)}, ${esc(b.zone)}</p>
            <div style="display:flex;justify-content:space-between;align-items:center">
              <span style="font-size:10px;font-weight:700;color:${b.fill_level >= 85 ? '#dc2626' : '#16a34a'}">${b.fill_level}% full</span>
              <button onclick="window._citReportBin(${b.id})" style="font-size:9px;font-weight:700;padding:3px 8px;border:none;border-radius:4px;cursor:pointer;background:#e11d48;color:#fff">Report</button>
            </div>
          </div>
        `);
      });

      rcs.forEach(rc => {
        const ic = L.divIcon({ className: '', html: `<div class="mk s-rc" style="width:14px;height:14px;border-radius:3px"></div>`, iconSize: [14, 14], iconAnchor: [7, 7] });
        L.marker([rc.latitude, rc.longitude], { icon: ic }).addTo(cm).bindPopup(`<b>${esc(rc.name)}</b><br>${esc(rc.address)}<br>Load: ${rc.used_tons_day}/${rc.capacity_tons_day} T`);
      });

      el.querySelectorAll('.cit-bin-loc').forEach(btn => btn.addEventListener('click', () => {
        const lat = parseFloat(btn.dataset.lat);
        const lng = parseFloat(btn.dataset.lng);
        const lbl = btn.dataset.lbl;
        cm.setView([lat, lng], 15, { animate: true });
        L.popup().setLatLng([lat, lng]).setContent(`<b style="font-family:Inter,sans-serif;font-size:11px">${esc(lbl)}</b>`).openOn(cm);
      }));

      setTimeout(() => cm.invalidateSize(), 150);
    }, 60);
  }

  /* ---------------- NOTIFICATIONS ---------------- */
  async function refreshNotifications() {
    try {
      const data = await api('/api/notifications');
      const items = data.items || [];
      const unread = data.unread_count || 0;
      const badgeEl = document.getElementById('nBadge');
      badgeEl.textContent = unread > 99 ? '99+' : String(unread);
      badgeEl.style.display = unread > 0 ? '' : 'none';

      const listEl = document.getElementById('nList');
      if (!items.length) {
        listEl.innerHTML = '<div class="px-3 py-6 text-[11px] text-slate-400 text-center">No notifications yet</div>';
        return;
      }
      listEl.innerHTML = items.slice(0, 12).map(n => {
        const iconMap = {
          critical: 'fa-triangle-exclamation bg-rose-50 text-rose-500',
          warning: 'fa-circle-exclamation bg-amber-50 text-amber-500',
          success: 'fa-circle-check bg-emerald-50 text-emerald-500',
          info: 'fa-circle-info bg-blue-50 text-blue-500',
        };
        return `<div class="ddi flex items-start gap-2.5 px-3 py-2.5 hover:bg-slate-50 border-b bc border-slate-50 last:border-0 ${n.is_read ? 'opacity-65' : ''}">
          <div class="w-6 h-6 rounded flex items-center justify-center flex-shrink-0 text-[10px] ${iconMap[n.category] || iconMap.info}">
            <i class="fa-solid ${iconMap[n.category]?.split(' ')[0] || 'fa-circle-info'}"></i>
          </div>
          <div class="flex-1 min-w-0">
            <p class="text-[11px] font-semibold tm text-slate-700 truncate">${esc(n.title)}</p>
            <p class="text-[10px] ts text-slate-500 line-clamp-2">${esc(n.message)}</p>
            <p class="text-[9px] text-slate-400 mt-0.5">${timeAgo(n.created_at)}</p>
          </div>
        </div>`;
      }).join('');
    } catch {}
  }

  /* ---------------- 1. DASHBOARD OVERVIEW ---------------- */
  function ensureMap() {
    if (state.map) {
      setTimeout(() => state.map.invalidateSize(), 100);
      return;
    }
    const streetLayer = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    });
    const satelliteLayer = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{x}/{y}', {
      maxZoom: 19,
      attribution: 'Tiles &copy; Esri',
    });
    const lightLayer = L.tileLayer('https://{s}.basemaps.cartocdn.com/light_all/{z}/{x}/{y}{r}.png', {
      maxZoom: 19,
      attribution: '&copy; CARTO',
    });

    state.map = L.map('map', {
      center: [19.9975, 73.7898],
      zoom: 12,
      zoomControl: true,
      layers: [streetLayer],
    });

    L.control.layers(
      {
        'Street Map': streetLayer,
        'Satellite': satelliteLayer,
        'Minimal Light': lightLayer,
      },
      null,
      { position: 'topright', collapsed: true }
    ).addTo(state.map);

    state.mapLayers = L.layerGroup().addTo(state.map);
    state.routeLayers = L.layerGroup().addTo(state.map);
  }

  function renderRoutePolylines(ov) {
    if (!state.routeLayers) return;
    state.routeLayers.clearLayers();
    if (!state.showRoutes) return;

    const palette = ['#2563eb', '#059669', '#d97706', '#7c3aed', '#dc2626', '#0891b2'];
    const bins = ov.bins || [];
    const rcs = ov.recycling_centers || [];

    (ov.routes || []).forEach((rt, idx) => {
      const zoneBins = bins.filter(b => b.zone === rt.zone);
      if (!zoneBins.length) return;
      const pts = zoneBins.map(b => [b.latitude, b.longitude]);
      const zoneRc = rcs.find(r => r.zone === rt.zone) || rcs[0];
      if (zoneRc) pts.push([zoneRc.latitude, zoneRc.longitude]);
      if (pts.length < 2) return;

      const color = rt.status === 'delayed' ? '#ef4444' : palette[idx % palette.length];
      L.polyline(pts, {
        color,
        weight: 3,
        opacity: 0.75,
        dashArray: rt.status === 'scheduled' ? '6, 6' : null,
      }).addTo(state.routeLayers).bindPopup(`
        <div style="font-family:Inter,sans-serif;min-width:150px">
          <p style="font-size:12px;font-weight:700;margin:0 0 2px;color:#0f172a">${esc(rt.route_code)} — ${esc(rt.name)}</p>
          <p style="font-size:10px;color:#64748b;margin:0 0 4px">${esc(rt.zone)} • ${rt.estimated_distance_km} km (${rt.stops_count} stops)</p>
          <p style="font-size:10px;font-weight:700;margin:0;color:${color}">${esc(rt.status.toUpperCase())} ${rt.vehicle_code ? '• ' + esc(rt.vehicle_code) : ''}</p>
        </div>
      `);
    });
  }

  async function locateOnMap(lat, lng, label) {
    await navigateTo('dashboard');
    setTimeout(() => {
      if (!state.map) return;
      state.map.setView([lat, lng], 15, { animate: true });
      L.popup({ closeButton: true })
        .setLatLng([lat, lng])
        .setContent(`<div style="font-family:Inter,sans-serif;font-size:11px;font-weight:700;color:#0f172a">${esc(label)}</div>`)
        .openOn(state.map);
    }, 300);
  }

  function renderMapMarkers(ov) {
    ensureMap();
    state.mapLayers.clearLayers();
    const critTh = ov.thresholds.critical;
    const warnTh = ov.thresholds.warning;

    (ov.bins || []).forEach(b => {
      let cls = 's-ok', col = '#22c55e', statusTxt = `${b.fill_level}% — Normal`;
      if (b.status !== 'active') {
        cls = 's-off'; col = '#94a3b8'; statusTxt = `${b.status.toUpperCase()} (${b.fill_level}%)`;
      } else if (b.fill_level >= critTh) {
        cls = 's-crit'; col = '#ef4444'; statusTxt = `${b.fill_level}% — Critical`;
      } else if (b.fill_level >= warnTh) {
        cls = 's-warn'; col = '#f59e0b'; statusTxt = `${b.fill_level}% — Warning`;
      }
      const size = cls === 's-crit' ? 13 : 11;
      const icon = L.divIcon({
        className: '',
        html: `<div class="mk ${cls}" style="width:${size}px;height:${size}px;position:relative;"></div>`,
        iconSize: [size, size],
        iconAnchor: [size / 2, size / 2],
      });
      const marker = L.marker([b.latitude, b.longitude], { icon }).addTo(state.mapLayers);
      marker.bindPopup(`
        <div style="font-family:Inter,sans-serif;min-width:165px">
          <p style="font-size:12px;font-weight:700;margin:0 0 2px;color:#0f172a">${esc(b.bin_code)} (${esc(b.waste_type)})</p>
          <p style="font-size:10px;color:#64748b;margin:0 0 6px">${esc(b.location)}, ${esc(b.zone)}</p>
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <span style="font-size:10px;font-weight:700;color:${col}">${esc(statusTxt)}</span>
            <button onclick="window._swBinAction(${b.id})" style="font-size:9px;font-weight:700;padding:3px 8px;border:none;border-radius:4px;cursor:pointer;background:${cls === 's-crit' ? '#ef4444' : '#2563eb'};color:#fff">${cls === 's-crit' ? 'Dispatch' : 'Manage'}</button>
          </div>
        </div>
      `, { closeButton: false });
    });

    (ov.recycling_centers || []).forEach(rc => {
      const icon = L.divIcon({
        className: '',
        html: `<div class="mk s-rc" style="width:14px;height:14px;position:relative;border-radius:3px;"></div>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7],
      });
      L.marker([rc.latitude, rc.longitude], { icon }).addTo(state.mapLayers).bindPopup(`
        <div style="font-family:Inter,sans-serif;min-width:155px">
          <p style="font-size:12px;font-weight:700;margin:0 0 2px;color:#4338ca">${esc(rc.center_code)} — ${esc(rc.name)}</p>
          <p style="font-size:10px;color:#64748b;margin:0 0 4px">${esc(rc.zone)} • Recycling Center</p>
          <p style="font-size:10px;font-weight:600;margin:0;color:#0f172a">Load: ${rc.used_tons_day}/${rc.capacity_tons_day} T/day</p>
        </div>
      `, { closeButton: false });
    });

    (ov.processing_plants || []).forEach(pp => {
      const icon = L.divIcon({
        className: '',
        html: `<div class="mk s-pp" style="width:14px;height:14px;position:relative;border-radius:3px;"></div>`,
        iconSize: [14, 14],
        iconAnchor: [7, 7],
      });
      L.marker([pp.latitude, pp.longitude], { icon }).addTo(state.mapLayers).bindPopup(`
        <div style="font-family:Inter,sans-serif;min-width:155px">
          <p style="font-size:12px;font-weight:700;margin:0 0 2px;color:#0f766e">${esc(pp.plant_code)} — ${esc(pp.name)}</p>
          <p style="font-size:10px;color:#64748b;margin:0 0 4px">${esc(pp.plant_type)} • ${esc(pp.zone)}</p>
          <p style="font-size:10px;font-weight:600;margin:0;color:#0f172a">Load: ${pp.current_load_tons}/${pp.capacity_tons_day} T (${pp.efficiency_pct}% eff.)</p>
        </div>
      `, { closeButton: false });
    });

    renderRoutePolylines(ov);
  }

  window._swBinAction = binId => {
    if (state.map) state.map.closePopup();
    const bin = state.overview?.bins?.find(b => b.id === binId);
    if (!bin) return;
    if (bin.fill_level >= (state.overview?.thresholds?.critical || 85) && canMutate()) {
      openCollectionModal({ bin_id: bin.id, zone: bin.zone, waste_type: bin.waste_type });
    } else {
      navigateTo('bins');
    }
  };

  function renderDashboardAlerts(ov) {
    const list = ov.alerts || [];
    const filtered = state.alertFilter === 'critical' ? list.filter(a => a.alert_type === 'critical') : list;
    const dot = document.querySelector('.sb-dot');
    if (dot) dot.style.display = list.length ? '' : 'none';

    const el = document.getElementById('aList');
    if (!filtered.length) {
      el.innerHTML = `<div class="h-full flex flex-col items-center justify-center text-center py-10 text-slate-400">
        <i class="fa-regular fa-circle-check text-2xl text-emerald-500 mb-2"></i>
        <p class="text-[11px] font-semibold">No active ${state.alertFilter === 'critical' ? 'critical ' : ''}alerts</p>
      </div>`;
      return;
    }

    el.innerHTML = filtered.map(a => {
      const cls = a.alert_type === 'critical'
        ? 'ac border-rose-100 bg-rose-50/30'
        : a.alert_type === 'warning'
          ? 'aw border-amber-100 bg-amber-50/20'
          : 'ai border-blue-100 bg-blue-50/20';
      const ic = a.alert_type === 'critical'
        ? 'fa-triangle-exclamation bg-rose-50 text-rose-500'
        : a.alert_type === 'warning'
          ? 'fa-circle-exclamation bg-amber-50 text-amber-500'
          : 'fa-circle-info bg-blue-50 text-blue-500';
      return `<div class="acr flex items-start gap-2.5 p-2.5 rounded-lg border ${cls}">
        <div class="w-7 h-7 rounded-md flex items-center justify-center flex-shrink-0 text-[11px] ${ic.split(' ').slice(1).join(' ')}">
          <i class="fa-solid ${ic.split(' ')[0]}"></i>
        </div>
        <div class="flex-1 min-w-0">
          <div class="flex justify-between items-baseline gap-2">
            <h4 class="text-[11px] font-semibold tm text-slate-800 truncate">${esc(a.title)}</h4>
            <span class="text-[9px] text-slate-400 flex-shrink-0">${timeAgo(a.created_at)}</span>
          </div>
          <p class="text-[10px] ts text-slate-500 mt-0.5 leading-snug">${esc(a.description)}</p>
          ${canMutate() ? `<div class="flex items-center gap-2 mt-1.5">
            ${a.status === 'open' ? `<button class="dash-ack text-[9px] font-bold text-blue-600 hover:underline cursor-pointer" data-id="${a.id}">Acknowledge</button>` : `<span class="text-[9px] font-bold text-blue-500">Acknowledged</span>`}
            <button class="dash-res text-[9px] font-bold text-blue-600 hover:underline cursor-pointer" data-id="${a.id}">Resolve</button>
          </div>` : ''}
        </div>
      </div>`;
    }).join('');
  }

  function renderDashboardCharts(ov) {
    // 1. Bin Donut
    const bd = ov.bin_breakdown;
    document.getElementById('donutActiveCount').textContent = bd.active;
    document.getElementById('statEmpty').textContent = bd.empty;
    document.getElementById('statMed').textContent = bd.medium;
    document.getElementById('statFull').textContent = bd.full;
    document.getElementById('statOff').textContent = bd.offline;

    if (state.charts.binDonut) state.charts.binDonut.destroy();
    state.charts.binDonut = new Chart(document.getElementById('binDonut').getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: ['Normal', 'Warning', 'Full', 'Inactive'],
        datasets: [{ data: [bd.empty, bd.medium, bd.full, bd.offline], backgroundColor: ['#22c55e', '#f59e0b', '#ef4444', '#c0c8d4'], borderWidth: 0 }],
      },
      options: { cutout: '76%', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, animation: { duration: 400 } },
    });

    // 2. Trend Line Chart
    renderTrendChart(ov);

    // 3. Waste Mix Donut
    const wm = ov.waste_mix;
    const mixItems = [
      { label: 'Organic', val: wm.Organic || 0, dot: 'bg-emerald-500', hex: '#22c55e' },
      { label: 'Recyclable', val: wm.Recyclable || 0, dot: 'bg-teal-400', hex: '#2dd4bf' },
      { label: 'General', val: wm.General || 0, dot: 'bg-amber-400', hex: '#f59e0b' },
      { label: 'Hazardous', val: wm.Hazardous || 0, dot: 'bg-rose-400', hex: '#fb7185' },
      { label: 'Other', val: wm.Other || 0, dot: 'bg-slate-300', hex: '#cbd5e1' },
    ];
    document.getElementById('wasteMixLegend').innerHTML = mixItems.map(m =>
      `<div class="flex justify-between"><span class="flex items-center gap-1.5"><span class="w-2 h-2 rounded-full ${m.dot}"></span>${m.label}</span><span class="tm text-slate-700 font-bold">${m.val}%</span></div>`
    ).join('');

    if (state.charts.wasteC) state.charts.wasteC.destroy();
    state.charts.wasteC = new Chart(document.getElementById('wasteC').getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: mixItems.map(m => m.label),
        datasets: [{ data: mixItems.map(m => m.val), backgroundColor: mixItems.map(m => m.hex), borderWidth: 2, borderColor: '#fff' }],
      },
      options: { cutout: '65%', responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, animation: { duration: 400 } },
    });
  }

  function renderTrendChart(ov) {
    const series = ov.trends[state.trendPeriod] || ov.trends.daily;
    if (state.charts.trendC) state.charts.trendC.destroy();
    state.charts.trendC = new Chart(document.getElementById('trendC').getContext('2d'), {
      type: 'line',
      data: {
        labels: series.labels,
        datasets: [{
          label: 'Tons Collected',
          data: series.data,
          borderColor: '#2563eb',
          borderWidth: 2,
          pointRadius: 3,
          pointBackgroundColor: '#2563eb',
          tension: 0.35,
          fill: true,
          backgroundColor: c => {
            const g = c.chart.ctx.createLinearGradient(0, 0, 0, 160);
            g.addColorStop(0, 'rgba(37,99,235,0.16)');
            g.addColorStop(1, 'rgba(37,99,235,0)');
            return g;
          },
        }],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 9 }, color: '#94a3b8' } },
          y: { beginAtZero: true, grid: { color: 'rgba(148,163,184,0.15)' }, ticks: { font: { size: 9 }, color: '#94a3b8' } },
        },
      },
    });
  }

  async function loadDashboard() {
    const ov = await api('/api/dashboard/overview');
    state.overview = ov;

    document.getElementById('dashMunicipality').textContent = ov.municipality_name;
    const k = ov.kpis;
    document.getElementById('kpiWasteTons').textContent = k.total_waste_tons.toFixed(1);
    document.getElementById('kpiCompletedTag').textContent = `${k.completed_collections} completed`;
    document.getElementById('kpiActiveBins').textContent = k.active_bins;
    document.getElementById('kpiTotalBinsTxt').textContent = `of ${k.total_bins}`;
    document.getElementById('kpiAvgFillTag').textContent = `Avg ${k.avg_fill_level}% fill`;
    document.getElementById('kpiOfflineTxt').textContent = `${k.inactive_bins + k.maint_bins} offline/maint`;
    document.getElementById('kpiPendingCols').textContent = k.pending_collections;
    document.getElementById('kpiTotalColsTxt').textContent = `of ${k.total_collections}`;
    document.getElementById('kpiOverdueTag').textContent = `${k.overdue_collections} overdue`;
    document.getElementById('kpiComplaintsTxt').textContent = `${k.open_complaints} open reports`;
    document.getElementById('kpiRecyclingRate').textContent = k.recycling_rate.toFixed(1);
    document.getElementById('kpiRcProcTag').textContent = `${k.rc_processed_tons} T/day`;

    // Sidebar goal
    const goalPct = Math.min(100, Math.round((k.recycling_rate / (ov.thresholds.target_pct || 78)) * 100));
    document.getElementById('goalBar').style.width = `${goalPct}%`;
    document.getElementById('goalPct').textContent = `${k.recycling_rate}% / ${ov.thresholds.target_pct}% target`;

    // Fleet
    document.getElementById('fleetTotalTxt').textContent = `${ov.fleet.total} vehicles`;
    document.getElementById('flEnRoute').textContent = ov.fleet.en_route;
    document.getElementById('flReturning').textContent = ov.fleet.returning;
    document.getElementById('flMaint').textContent = ov.fleet.maintenance;
    document.getElementById('flIdle').textContent = ov.fleet.idle;

    // Recycling Centers table
    const rcs = ov.recycling_centers || [];
    const activeRc = rcs.filter(r => r.status !== 'maintenance').length;
    document.getElementById('rcActiveBadge').textContent = `${activeRc} Active`;
    document.getElementById('rcBody').innerHTML = rcs.slice(0, 6).map(rc => {
      const pct = Math.min(100, Math.round((rc.used_tons_day / rc.capacity_tons_day) * 100));
      return `<tr class="border-b bc border-slate-50 hover:bg-slate-50/60 transition-colors">
        <td class="px-4 py-2.5"><p class="font-semibold tm text-slate-800 text-[11px]">${esc(rc.name)}</p><p class="text-[9px] tmu text-slate-400">${esc(rc.center_code)}</p></td>
        <td class="px-3 py-2.5 ts text-slate-600">${esc(rc.zone)}</td>
        <td class="px-3 py-2.5"><div class="flex items-center gap-2"><div class="w-16 pb bg-slate-100 h-1 rounded-full"><div class="h-full rounded-full ${pct > 85 ? 'bg-amber-500' : 'bg-indigo-500'}" style="width:${pct}%"></div></div><span class="text-[10px] tmu text-slate-400">${rc.used_tons_day}/${rc.capacity_tons_day}T</span></div></td>
        <td class="px-3 py-2.5 font-semibold tm text-slate-800">${rc.processed_today_tons} T</td>
        <td class="px-3 py-2.5">${statusBadge(rc.status)}</td>
        <td class="px-4 py-2.5 text-right"><button class="dash-rc-go text-[10px] font-semibold text-indigo-600 hover:underline cursor-pointer">Manage</button></td>
      </tr>`;
    }).join('') || `<tr><td colspan="6" class="px-4 py-6 text-center text-slate-400">No recycling centers</td></tr>`;

    // Processing Plants summary
    document.getElementById('ppSummaryBox').innerHTML = (ov.processing_plants || []).slice(0, 3).map(pp => {
      const pct = Math.min(100, Math.round((pp.current_load_tons / pp.capacity_tons_day) * 100));
      return `<div>
        <div class="flex justify-between font-semibold text-slate-600 mb-1">
          <span class="truncate mr-2 tm">${esc(pp.name)}</span>
          <span class="tm text-slate-800 flex-shrink-0">${pct}% load</span>
        </div>
        <div class="pb bg-slate-100 h-1 rounded-full"><div class="bg-teal-500 h-full rounded-full" style="width:${pct}%"></div></div>
      </div>`;
    }).join('') || '<p class="text-slate-400 text-center py-4">No plants configured</p>';

    // Sector bars
    document.getElementById('sectorBars').innerHTML = (ov.sectors || []).slice(0, 4).map(s => `
      <div>
        <div class="flex justify-between font-semibold text-slate-600 mb-1"><span class="tm">${esc(s.zone)}</span><span class="tm text-slate-800">${s.score}%</span></div>
        <div class="pb bg-slate-100 h-1 rounded-full"><div class="${s.score >= 85 ? 'bg-emerald-500' : s.score >= 70 ? 'bg-amber-500' : 'bg-rose-500'} h-full rounded-full" style="width:${s.score}%"></div></div>
      </div>
    `).join('') || '<p class="text-slate-400 text-center py-4">No zone metrics</p>';

    renderMapMarkers(ov);
    renderDashboardAlerts(ov);
    renderDashboardCharts(ov);
  }

  /* ---------------- MODULE HEADER & TABLE HELPERS ---------------- */
  function moduleHeader({ title, subtitle, addLabel, addId, exportDataset, extraBtns = '' }) {
    return `<div class="flex flex-col sm:flex-row justify-between sm:items-center gap-3 pb-1">
      <div>
        <h2 class="text-xl font-extrabold tm text-slate-900 tracking-tight">${esc(title)}</h2>
        <p class="text-[12px] ts text-slate-500 mt-0.5">${esc(subtitle)}</p>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        ${extraBtns}
        ${exportDataset ? `<button onclick="window._exportCsv('${exportDataset}')" class="h-9 px-3.5 cd bg-white border border-slate-200/90 rounded-xl flex items-center gap-1.5 text-[11.5px] font-semibold tm text-slate-700 cursor-pointer hover:bg-slate-50 shadow-sm transition-colors"><i class="fa-solid fa-download text-[10px] text-slate-400"></i>Export CSV</button>` : ''}
        ${addLabel && canMutate() ? `<button id="${addId}" class="h-9 px-3.5 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-700 hover:to-indigo-700 text-white rounded-xl flex items-center gap-1.5 text-[11.5px] font-bold shadow-sm shadow-blue-600/20 cursor-pointer transition-all"><i class="fa-solid fa-plus text-[10px]"></i>${esc(addLabel)}</button>` : ''}
      </div>
    </div>`;
  }
  window._exportCsv = downloadCsv;

  /* ---------------- 2. WASTE BINS VIEW ---------------- */
  async function loadBinsView() {
    const f = state.filters.bins;
    const qs = new URLSearchParams(f).toString();
    const data = await api(`/api/bins?${qs}`);
    const items = data.items || [];
    state.refs.bins = items;

    const el = document.getElementById('view-bins');
    el.innerHTML = `
      ${moduleHeader({ title: 'Waste Bin Management', subtitle: 'Monitor, update fill levels, and manage Nashik smart waste bins', addLabel: 'Add Waste Bin', addId: 'btnAddBin', exportDataset: 'bins' })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex flex-wrap gap-2 items-center">
        <input id="binSearch" value="${esc(f.search)}" placeholder="Search code, location, zone..." class="ib h-8 px-3 border border-slate-200 rounded-lg text-[12px] flex-1 min-w-[180px] outline-none focus:border-blue-500">
        <select id="binZone" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Zones</option>${ZONES.map(z => `<option ${f.zone === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>
        <select id="binStatus" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Status</option><option value="active" ${f.status === 'active' ? 'selected' : ''}>Active</option><option value="inactive" ${f.status === 'inactive' ? 'selected' : ''}>Inactive</option><option value="maintenance" ${f.status === 'maintenance' ? 'selected' : ''}>Maintenance</option></select>
        <select id="binType" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Types</option>${['General', 'Recyclable', 'Organic', 'Hazardous'].map(t => `<option ${f.waste_type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
        <select id="binSort" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="bin_code:asc" ${f.sort_by === 'bin_code' ? 'selected' : ''}>Sort: Code</option><option value="fill_level:desc" ${f.sort_by === 'fill_level' && f.sort_dir === 'desc' ? 'selected' : ''}>Sort: Highest Fill</option><option value="fill_level:asc" ${f.sort_by === 'fill_level' && f.sort_dir === 'asc' ? 'selected' : ''}>Sort: Lowest Fill</option><option value="zone:asc" ${f.sort_by === 'zone' ? 'selected' : ''}>Sort: Zone</option></select>
      </div>
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="tbl w-full text-[11.5px]">
            <thead><tr class="border-b bc border-slate-100">
              <th class="text-left px-4 py-2.5 text-[10px] uppercase text-slate-400">Bin</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Zone</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Type</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Fill Level</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Status</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Last Collected</th>
              <th class="text-right px-4 py-2.5 text-[10px] uppercase text-slate-400">Actions</th>
            </tr></thead>
            <tbody>
              ${items.length ? items.map(b => {
                const barCol = b.fill_level >= 85 ? 'bg-rose-500' : b.fill_level >= 65 ? 'bg-amber-500' : 'bg-emerald-500';
                return `<tr class="border-b bc border-slate-50 hover:bg-slate-50/50">
                  <td class="px-4 py-2.5"><p class="font-bold tm text-slate-800">${esc(b.bin_code)}</p><p class="text-[10px] ts text-slate-500">${esc(b.location)}</p></td>
                  <td class="px-3 py-2.5">${esc(b.zone)}</td>
                  <td class="px-3 py-2.5">${badge(b.waste_type, b.waste_type === 'Hazardous' ? 'crit' : b.waste_type === 'Organic' ? 'ok' : 'info')}</td>
                  <td class="px-3 py-2.5"><div class="flex items-center gap-2"><div class="w-20 pb bg-slate-100 h-1.5 rounded-full"><div class="${barCol} h-full rounded-full" style="width:${b.fill_level}%"></div></div><span class="font-bold tm">${b.fill_level}%</span></div></td>
                  <td class="px-3 py-2.5">${statusBadge(b.status)}</td>
                  <td class="px-3 py-2.5 text-[10.5px] ts text-slate-500">${fmtDate(b.last_collected_at)}</td>
                  <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1.5">
                    <button class="bin-loc text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${b.id}" title="Locate on Map"><i class="fa-solid fa-location-crosshairs"></i></button>
                    <button class="bin-view text-slate-500 hover:text-slate-800 cursor-pointer px-1.5 py-1" data-id="${b.id}" title="View"><i class="fa-regular fa-eye"></i></button>
                    ${canMutate() ? `<button class="bin-edit text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${b.id}" title="Edit"><i class="fa-regular fa-pen-to-square"></i></button>
                    <button class="bin-del text-rose-600 hover:text-rose-800 cursor-pointer px-1.5 py-1" data-id="${b.id}" title="Delete"><i class="fa-regular fa-trash-can"></i></button>` : ''}
                  </td>
                </tr>`;
              }).join('') : `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">No waste bins match your filters.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    el.querySelector('#binSearch').addEventListener('change', e => { f.search = e.target.value; loadBinsView(); });
    el.querySelector('#binZone').addEventListener('change', e => { f.zone = e.target.value; loadBinsView(); });
    el.querySelector('#binStatus').addEventListener('change', e => { f.status = e.target.value; loadBinsView(); });
    el.querySelector('#binType').addEventListener('change', e => { f.waste_type = e.target.value; loadBinsView(); });
    el.querySelector('#binSort').addEventListener('change', e => { const [sb, sd] = e.target.value.split(':'); f.sort_by = sb; f.sort_dir = sd; loadBinsView(); });
    el.querySelector('#btnAddBin')?.addEventListener('click', () => openBinModal());

    el.querySelectorAll('.bin-loc').forEach(btn => btn.addEventListener('click', () => {
      const b = items.find(x => x.id === +btn.dataset.id);
      if (b) locateOnMap(b.latitude, b.longitude, `${b.bin_code} — ${b.location} (${b.fill_level}%)`);
    }));
    el.querySelectorAll('.bin-view').forEach(btn => btn.addEventListener('click', () => {
      const b = items.find(x => x.id === +btn.dataset.id);
      if (b) openBinModal(b, true);
    }));
    el.querySelectorAll('.bin-edit').forEach(btn => btn.addEventListener('click', () => {
      const b = items.find(x => x.id === +btn.dataset.id);
      if (b) openBinModal(b, false);
    }));
    el.querySelectorAll('.bin-del').forEach(btn => btn.addEventListener('click', () => {
      const b = items.find(x => x.id === +btn.dataset.id);
      if (b) openConfirm('Delete Waste Bin', `Delete bin ${b.bin_code} (${b.location}) from SQLite?`, async () => {
        await api(`/api/bins/${b.id}`, { method: 'DELETE' });
        toast(`Bin ${b.bin_code} deleted`, 'ok');
        await loadRefs();
        await loadBinsView();
      });
    }));
  }

  function openBinModal(bin = null, readOnly = false) {
    const isEdit = !!bin;
    openFormModal({
      title: readOnly ? `Bin Details: ${bin.bin_code}` : (isEdit ? `Edit Bin: ${bin.bin_code}` : 'Add New Waste Bin'),
      readOnly,
      coordPicker: true,
      initial: bin || { capacity_liters: 240, fill_level: 15, status: 'active', waste_type: 'General', zone: 'Panchavati' },
      fields: [
        { name: 'bin_code', label: 'Bin Code', required: true, placeholder: 'WB-1400', disabled: isEdit },
        { name: 'zone', label: 'Zone', type: 'select', options: ZONES, required: true },
        { name: 'location', label: 'Location / Street', required: true, full: true, placeholder: 'e.g. Panchavati Bus Stand, Nashik' },
        { name: 'waste_type', label: 'Waste Type', type: 'select', options: ['General', 'Recyclable', 'Organic', 'Hazardous'], required: true },
        { name: 'status', label: 'Status', type: 'select', options: [{ value: 'active', label: 'Active' }, { value: 'inactive', label: 'Inactive' }, { value: 'maintenance', label: 'Maintenance' }], required: true },
        { name: 'fill_level', label: 'Fill Level (%)', type: 'number', min: 0, max: 100, required: true },
        { name: 'capacity_liters', label: 'Capacity (Liters)', type: 'number', min: 50, max: 5000, required: true },
        { name: 'latitude', label: 'Latitude (optional)', type: 'number', step: '0.0001', placeholder: '19.9975' },
        { name: 'longitude', label: 'Longitude (optional)', type: 'number', step: '0.0001', placeholder: '73.7898' },
      ],
      submitLabel: isEdit ? 'Update Bin' : 'Create Bin',
      onSubmit: async payload => {
        if (payload.latitude === null) delete payload.latitude;
        if (payload.longitude === null) delete payload.longitude;
        if (isEdit) {
          await api(`/api/bins/${bin.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast(`Bin ${bin.bin_code} updated`, 'ok');
        } else {
          await api('/api/bins', { method: 'POST', body: JSON.stringify(payload) });
          toast(`Bin ${payload.bin_code} added`, 'ok');
        }
        await loadRefs();
        await loadActiveView();
      },
    });
  }

  /* ---------------- 3. COLLECTIONS VIEW ---------------- */
  async function loadCollectionsView() {
    const f = state.filters.collections;
    const qs = new URLSearchParams(f).toString();
    const data = await api(`/api/collections?${qs}`);
    const items = data.items || [];

    const el = document.getElementById('view-collections');
    el.innerHTML = `
      ${moduleHeader({ title: 'Waste Collection Management', subtitle: 'Schedule pickups, complete collections, and track collected tonnage', addLabel: 'Log Collection', addId: 'btnAddCol', exportDataset: 'collections' })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex flex-wrap gap-2 items-center">
        <input id="colSearch" value="${esc(f.search)}" placeholder="Search code, bin, vehicle, zone..." class="ib h-8 px-3 border border-slate-200 rounded-lg text-[12px] flex-1 min-w-[180px] outline-none focus:border-blue-500">
        <select id="colZone" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Zones</option>${ZONES.map(z => `<option ${f.zone === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>
        <select id="colStatus" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Status</option>${['pending', 'in_progress', 'completed', 'overdue'].map(s => `<option value="${s}" ${f.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select>
        <select id="colType" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Waste Types</option>${['General', 'Recyclable', 'Organic', 'Hazardous', 'Other'].map(t => `<option ${f.waste_type === t ? 'selected' : ''}>${t}</option>`).join('')}</select>
      </div>
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="tbl w-full text-[11.5px]">
            <thead><tr class="border-b bc border-slate-100">
              <th class="text-left px-4 py-2.5 text-[10px] uppercase text-slate-400">Record</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Zone & Bin</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Route / Vehicle</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Waste & Weight</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Scheduled</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Status</th>
              <th class="text-right px-4 py-2.5 text-[10px] uppercase text-slate-400">Actions</th>
            </tr></thead>
            <tbody>
              ${items.length ? items.map(c => `<tr class="border-b bc border-slate-50 hover:bg-slate-50/50">
                <td class="px-4 py-2.5"><p class="font-bold tm text-slate-800">${esc(c.record_code)}</p><p class="text-[10px] ts text-slate-400 truncate max-w-[160px]">${esc(c.notes || '—')}</p></td>
                <td class="px-3 py-2.5"><p class="font-medium">${esc(c.zone)}</p><p class="text-[10px] text-slate-400">${esc(c.bin_code || 'General Area')}</p></td>
                <td class="px-3 py-2.5"><p>${esc(c.route_code || '—')}</p><p class="text-[10px] text-slate-400">${esc(c.vehicle_code || 'Unassigned')}</p></td>
                <td class="px-3 py-2.5"><span class="font-bold tm">${c.weight_tons} T</span> <span class="text-[10px] text-slate-400">${esc(c.waste_type)}</span></td>
                <td class="px-3 py-2.5 text-[10.5px] ts text-slate-500">${fmtDate(c.scheduled_at)}</td>
                <td class="px-3 py-2.5">${statusBadge(c.status)}</td>
                <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                  ${canMutate() && c.status !== 'completed' ? `<button class="col-done text-emerald-600 hover:text-emerald-800 font-bold text-[10px] cursor-pointer px-1.5 py-1 bg-emerald-50 rounded" data-id="${c.id}" title="Mark Completed">Complete</button>` : ''}
                  <button class="col-view text-slate-500 hover:text-slate-800 cursor-pointer px-1.5 py-1" data-id="${c.id}"><i class="fa-regular fa-eye"></i></button>
                  ${canMutate() ? `<button class="col-edit text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${c.id}"><i class="fa-regular fa-pen-to-square"></i></button>
                  <button class="col-del text-rose-600 hover:text-rose-800 cursor-pointer px-1.5 py-1" data-id="${c.id}"><i class="fa-regular fa-trash-can"></i></button>` : ''}
                </td>
              </tr>`).join('') : `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">No collection records found.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    el.querySelector('#colSearch').addEventListener('change', e => { f.search = e.target.value; loadCollectionsView(); });
    el.querySelector('#colZone').addEventListener('change', e => { f.zone = e.target.value; loadCollectionsView(); });
    el.querySelector('#colStatus').addEventListener('change', e => { f.status = e.target.value; loadCollectionsView(); });
    el.querySelector('#colType').addEventListener('change', e => { f.waste_type = e.target.value; loadCollectionsView(); });
    el.querySelector('#btnAddCol')?.addEventListener('click', () => openCollectionModal());

    el.querySelectorAll('.col-done').forEach(btn => btn.addEventListener('click', async () => {
      try {
        await api(`/api/collections/${btn.dataset.id}`, { method: 'PUT', body: JSON.stringify({ status: 'completed' }) });
        toast('Collection marked completed and bin emptied', 'ok');
        await loadCollectionsView();
      } catch (err) { toast(err.message, 'err'); }
    }));
    el.querySelectorAll('.col-view').forEach(btn => btn.addEventListener('click', () => {
      const c = items.find(x => x.id === +btn.dataset.id);
      if (c) openCollectionModal(c, true);
    }));
    el.querySelectorAll('.col-edit').forEach(btn => btn.addEventListener('click', () => {
      const c = items.find(x => x.id === +btn.dataset.id);
      if (c) openCollectionModal(c, false);
    }));
    el.querySelectorAll('.col-del').forEach(btn => btn.addEventListener('click', () => {
      const c = items.find(x => x.id === +btn.dataset.id);
      if (c) openConfirm('Delete Collection', `Delete record ${c.record_code}?`, async () => {
        await api(`/api/collections/${c.id}`, { method: 'DELETE' });
        toast(`Collection ${c.record_code} deleted`, 'ok');
        await loadCollectionsView();
      });
    }));
  }

  function openCollectionModal(rec = null, readOnly = false) {
    const isEdit = !!(rec && rec.id);
    const binOpts = [{ value: '', label: 'None / Zone-level' }, ...state.refs.bins.map(b => ({ value: b.id, label: `${b.bin_code} (${b.zone})` }))];
    const routeOpts = [{ value: '', label: 'Unassigned' }, ...state.refs.routes.map(r => ({ value: r.id, label: `${r.route_code} - ${r.name}` }))];
    const vehOpts = [{ value: '', label: 'Unassigned' }, ...state.refs.vehicles.map(v => ({ value: v.id, label: `${v.vehicle_code} (${v.driver_name})` }))];
    const defaultDt = new Date().toISOString().slice(0, 16);

    openFormModal({
      title: readOnly ? `Collection ${rec.record_code}` : (isEdit ? `Edit Collection ${rec.record_code}` : 'Log Waste Collection'),
      readOnly,
      initial: {
        zone: 'Panchavati',
        waste_type: 'General',
        weight_tons: 3.0,
        status: 'pending',
        scheduled_at: defaultDt,
        ...(rec || {}),
        scheduled_at: (rec?.scheduled_at || defaultDt).slice(0, 16),
      },
      fields: [
        { name: 'zone', label: 'Zone', type: 'select', options: ZONES, required: true },
        { name: 'waste_type', label: 'Waste Type', type: 'select', options: ['General', 'Recyclable', 'Organic', 'Hazardous', 'Other'], required: true },
        { name: 'bin_id', label: 'Waste Bin', type: 'select', options: binOpts, nullable: true },
        { name: 'route_id', label: 'Route', type: 'select', options: routeOpts, nullable: true },
        { name: 'vehicle_id', label: 'Vehicle', type: 'select', options: vehOpts, nullable: true },
        { name: 'weight_tons', label: 'Weight (Tons)', type: 'number', step: '0.1', min: 0, required: true },
        { name: 'scheduled_at', label: 'Scheduled Time', type: 'datetime-local', required: true },
        { name: 'status', label: 'Status', type: 'select', options: ['pending', 'in_progress', 'completed', 'overdue'], required: true },
        { name: 'notes', label: 'Notes', type: 'textarea', full: true, placeholder: 'Optional collection remarks' },
      ],
      submitLabel: isEdit ? 'Update Record' : 'Save Collection',
      onSubmit: async payload => {
        payload.bin_id = payload.bin_id ? Number(payload.bin_id) : null;
        payload.route_id = payload.route_id ? Number(payload.route_id) : null;
        payload.vehicle_id = payload.vehicle_id ? Number(payload.vehicle_id) : null;
        if (isEdit) {
          await api(`/api/collections/${rec.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast(`Collection ${rec.record_code} updated`, 'ok');
        } else {
          await api('/api/collections', { method: 'POST', body: JSON.stringify(payload) });
          toast('Collection record created', 'ok');
        }
        await loadActiveView();
      },
    });
  }

  /* ---------------- 4. ROUTES VIEW ---------------- */
  async function loadRoutesView() {
    const f = state.filters.routes;
    const qs = new URLSearchParams(f).toString();
    const data = await api(`/api/routes?${qs}`);
    const items = data.items || [];
    state.refs.routes = items;

    const el = document.getElementById('view-routes');
    el.innerHTML = `
      ${moduleHeader({ title: 'Collection Route Management', subtitle: 'Plan Nashik collection loops, assign vehicles, and track schedules', addLabel: 'Add Route', addId: 'btnAddRoute', exportDataset: 'routes' })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex flex-wrap gap-2">
        <input id="rtSearch" value="${esc(f.search)}" placeholder="Search route code, name, zone..." class="ib h-8 px-3 border border-slate-200 rounded-lg text-[12px] flex-1 min-w-[180px] outline-none">
        <select id="rtZone" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Zones</option>${ZONES.map(z => `<option ${f.zone === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>
        <select id="rtStatus" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Status</option>${['active', 'scheduled', 'delayed', 'completed'].map(s => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      </div>
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="tbl w-full text-[11.5px]">
            <thead><tr class="border-b bc border-slate-100">
              <th class="text-left px-4 py-2.5 text-[10px] uppercase text-slate-400">Route</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Zone</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Assigned Vehicle</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Distance / Stops</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Priority</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Status</th>
              <th class="text-right px-4 py-2.5 text-[10px] uppercase text-slate-400">Actions</th>
            </tr></thead>
            <tbody>
              ${items.length ? items.map(r => `<tr class="border-b bc border-slate-50 hover:bg-slate-50/50">
                <td class="px-4 py-2.5"><p class="font-bold tm text-slate-800">${esc(r.route_code)} — ${esc(r.name)}</p><p class="text-[10px] text-slate-400">${fmtDate(r.scheduled_time)}</p></td>
                <td class="px-3 py-2.5">${esc(r.zone)}</td>
                <td class="px-3 py-2.5">${r.vehicle_code ? `${esc(r.vehicle_code)} <span class="text-[10px] text-slate-400">(${esc(r.driver_name)})</span>` : '<span class="text-slate-400">Unassigned</span>'}</td>
                <td class="px-3 py-2.5">${r.estimated_distance_km} km • ${r.stops_count} stops</td>
                <td class="px-3 py-2.5">${badge(r.priority, r.priority === 'Emergency' ? 'crit' : r.priority === 'High' ? 'warn' : 'slate')}</td>
                <td class="px-3 py-2.5">${statusBadge(r.status)}</td>
                <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                  <button class="rt-view text-slate-500 hover:text-slate-800 cursor-pointer px-1.5 py-1" data-id="${r.id}"><i class="fa-regular fa-eye"></i></button>
                  ${canMutate() ? `<button class="rt-edit text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${r.id}"><i class="fa-regular fa-pen-to-square"></i></button>
                  <button class="rt-del text-rose-600 hover:text-rose-800 cursor-pointer px-1.5 py-1" data-id="${r.id}"><i class="fa-regular fa-trash-can"></i></button>` : ''}
                </td>
              </tr>`).join('') : `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">No routes found.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    el.querySelector('#rtSearch').addEventListener('change', e => { f.search = e.target.value; loadRoutesView(); });
    el.querySelector('#rtZone').addEventListener('change', e => { f.zone = e.target.value; loadRoutesView(); });
    el.querySelector('#rtStatus').addEventListener('change', e => { f.status = e.target.value; loadRoutesView(); });
    el.querySelector('#btnAddRoute')?.addEventListener('click', () => openRouteModal());

    el.querySelectorAll('.rt-view').forEach(b => b.addEventListener('click', () => openRouteModal(items.find(x => x.id === +b.dataset.id), true)));
    el.querySelectorAll('.rt-edit').forEach(b => b.addEventListener('click', () => openRouteModal(items.find(x => x.id === +b.dataset.id), false)));
    el.querySelectorAll('.rt-del').forEach(b => b.addEventListener('click', () => {
      const r = items.find(x => x.id === +b.dataset.id);
      if (r) openConfirm('Delete Route', `Delete route ${r.route_code} (${r.name})?`, async () => {
        await api(`/api/routes/${r.id}`, { method: 'DELETE' });
        toast(`Route ${r.route_code} deleted`, 'ok');
        await loadRefs();
        await loadRoutesView();
      });
    }));
  }

  function openRouteModal(route = null, readOnly = false) {
    const isEdit = !!route;
    const vehOpts = [{ value: '', label: 'Unassigned' }, ...state.refs.vehicles.map(v => ({ value: v.id, label: `${v.vehicle_code} — ${v.driver_name}` }))];
    const defaultDt = new Date().toISOString().slice(0, 16);
    openFormModal({
      title: readOnly ? `Route ${route.route_code}` : (isEdit ? `Edit Route ${route.route_code}` : 'Schedule Collection Route'),
      readOnly,
      initial: {
        zone: 'Panchavati',
        priority: 'Standard',
        status: 'scheduled',
        estimated_distance_km: 12.5,
        stops_count: 14,
        scheduled_time: defaultDt,
        ...(route || {}),
        scheduled_time: (route?.scheduled_time || defaultDt).slice(0, 16),
      },
      fields: [
        { name: 'route_code', label: 'Route Code', required: true, placeholder: 'R-30', disabled: isEdit },
        { name: 'name', label: 'Route Name', required: true, placeholder: 'Gangapur Morning Loop' },
        { name: 'zone', label: 'Zone', type: 'select', options: ZONES, required: true },
        { name: 'vehicle_id', label: 'Assigned Vehicle', type: 'select', options: vehOpts, nullable: true },
        { name: 'scheduled_time', label: 'Scheduled Time', type: 'datetime-local', required: true },
        { name: 'priority', label: 'Priority', type: 'select', options: ['Standard', 'High', 'Emergency'], required: true },
        { name: 'estimated_distance_km', label: 'Distance (km)', type: 'number', step: '0.1', min: 0.5, required: true },
        { name: 'stops_count', label: 'Stops Count', type: 'number', min: 1, required: true },
        { name: 'status', label: 'Status', type: 'select', options: ['scheduled', 'active', 'delayed', 'completed'], full: true, required: true },
      ],
      submitLabel: isEdit ? 'Update Route' : 'Create Route',
      onSubmit: async payload => {
        payload.vehicle_id = payload.vehicle_id ? Number(payload.vehicle_id) : null;
        if (isEdit) {
          await api(`/api/routes/${route.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast(`Route ${route.route_code} updated`, 'ok');
        } else {
          await api('/api/routes', { method: 'POST', body: JSON.stringify(payload) });
          toast(`Route ${payload.route_code} scheduled`, 'ok');
        }
        await loadRefs();
        await loadActiveView();
      },
    });
  }

  /* ---------------- 5. RECYCLING CENTERS VIEW ---------------- */
  async function loadRecyclingView() {
    const f = state.filters.recycling;
    const qs = new URLSearchParams(f).toString();
    const data = await api(`/api/recycling-centers?${qs}`);
    const items = data.items || [];

    const el = document.getElementById('view-recycling');
    el.innerHTML = `
      ${moduleHeader({ title: 'Recycling Center Management', subtitle: 'Manage Nashik MRF and dry-waste recycling hubs', addLabel: 'Add Center', addId: 'btnAddRc', exportDataset: 'recycling_centers' })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex flex-wrap gap-2">
        <input id="rcSearch" value="${esc(f.search)}" placeholder="Search code, name, zone..." class="ib h-8 px-3 border border-slate-200 rounded-lg text-[12px] flex-1 min-w-[180px] outline-none">
        <select id="rcZone" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Zones</option>${ZONES.map(z => `<option ${f.zone === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>
        <select id="rcStatus" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Status</option>${['active', 'warning', 'maintenance'].map(s => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      </div>
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="tbl w-full text-[11.5px]">
            <thead><tr class="border-b bc border-slate-100">
              <th class="text-left px-4 py-2.5 text-[10px] uppercase text-slate-400">Center</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Zone & Address</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Capacity Used</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Processed Today</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Status</th>
              <th class="text-right px-4 py-2.5 text-[10px] uppercase text-slate-400">Actions</th>
            </tr></thead>
            <tbody>
              ${items.length ? items.map(rc => {
                const pct = Math.min(100, Math.round((rc.used_tons_day / rc.capacity_tons_day) * 100));
                return `<tr class="border-b bc border-slate-50 hover:bg-slate-50/50">
                  <td class="px-4 py-2.5"><p class="font-bold tm text-slate-800">${esc(rc.name)}</p><p class="text-[10px] text-slate-400">${esc(rc.center_code)}</p></td>
                  <td class="px-3 py-2.5"><p>${esc(rc.zone)}</p><p class="text-[10px] text-slate-400">${esc(rc.address)}</p></td>
                  <td class="px-3 py-2.5"><div class="flex items-center gap-2"><div class="w-20 pb bg-slate-100 h-1.5 rounded-full"><div class="${pct > 85 ? 'bg-amber-500' : 'bg-indigo-500'} h-full rounded-full" style="width:${pct}%"></div></div><span class="text-[10.5px] font-semibold">${rc.used_tons_day}/${rc.capacity_tons_day} T</span></div></td>
                  <td class="px-3 py-2.5 font-bold tm">${rc.processed_today_tons} T</td>
                  <td class="px-3 py-2.5">${statusBadge(rc.status)}</td>
                  <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                    <button class="rc-loc text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${rc.id}" title="Locate on Map"><i class="fa-solid fa-location-crosshairs"></i></button>
                    <button class="rc-v text-slate-500 hover:text-slate-800 cursor-pointer px-1.5 py-1" data-id="${rc.id}"><i class="fa-regular fa-eye"></i></button>
                    ${canMutate() ? `<button class="rc-e text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${rc.id}"><i class="fa-regular fa-pen-to-square"></i></button>
                    <button class="rc-d text-rose-600 hover:text-rose-800 cursor-pointer px-1.5 py-1" data-id="${rc.id}"><i class="fa-regular fa-trash-can"></i></button>` : ''}
                  </td>
                </tr>`;
              }).join('') : `<tr><td colspan="6" class="px-4 py-10 text-center text-slate-400">No recycling centers found.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    el.querySelector('#rcSearch').addEventListener('change', e => { f.search = e.target.value; loadRecyclingView(); });
    el.querySelector('#rcZone').addEventListener('change', e => { f.zone = e.target.value; loadRecyclingView(); });
    el.querySelector('#rcStatus').addEventListener('change', e => { f.status = e.target.value; loadRecyclingView(); });
    el.querySelector('#btnAddRc')?.addEventListener('click', () => openRcModal());
    el.querySelectorAll('.rc-loc').forEach(b => b.addEventListener('click', () => {
      const r = items.find(x => x.id === +b.dataset.id);
      if (r) locateOnMap(r.latitude, r.longitude, `${r.center_code} — ${r.name}`);
    }));
    el.querySelectorAll('.rc-v').forEach(b => b.addEventListener('click', () => openRcModal(items.find(x => x.id === +b.dataset.id), true)));
    el.querySelectorAll('.rc-e').forEach(b => b.addEventListener('click', () => openRcModal(items.find(x => x.id === +b.dataset.id), false)));
    el.querySelectorAll('.rc-d').forEach(b => b.addEventListener('click', () => {
      const r = items.find(x => x.id === +b.dataset.id);
      if (r) openConfirm('Delete Recycling Center', `Delete ${r.name} (${r.center_code})?`, async () => {
        await api(`/api/recycling-centers/${r.id}`, { method: 'DELETE' });
        toast(`${r.name} deleted`, 'ok');
        await loadRecyclingView();
      });
    }));
  }

  function openRcModal(rc = null, readOnly = false) {
    const isEdit = !!rc;
    openFormModal({
      title: readOnly ? `Center: ${rc.name}` : (isEdit ? `Edit ${rc.name}` : 'Add Recycling Center'),
      readOnly,
      coordPicker: true,
      initial: rc || { zone: 'Panchavati', capacity_tons_day: 60, used_tons_day: 0, processed_today_tons: 0, status: 'active' },
      fields: [
        { name: 'name', label: 'Center Name', required: true, placeholder: 'Gangapur Dry Waste MRF' },
        { name: 'zone', label: 'Zone', type: 'select', options: ZONES, required: true },
        { name: 'address', label: 'Address', required: true, full: true, placeholder: 'Plot / Road, Nashik' },
        { name: 'capacity_tons_day', label: 'Capacity (T/day)', type: 'number', step: '0.5', min: 1, required: true },
        { name: 'used_tons_day', label: 'Current Load (T)', type: 'number', step: '0.5', min: 0, required: true },
        { name: 'processed_today_tons', label: 'Processed Today (T)', type: 'number', step: '0.1', min: 0, required: true },
        { name: 'status', label: 'Status', type: 'select', options: ['active', 'warning', 'maintenance'], required: true },
        { name: 'latitude', label: 'Latitude', type: 'number', step: '0.0001' },
        { name: 'longitude', label: 'Longitude', type: 'number', step: '0.0001' },
      ],
      submitLabel: isEdit ? 'Update Center' : 'Add Center',
      onSubmit: async payload => {
        if (payload.latitude === null) delete payload.latitude;
        if (payload.longitude === null) delete payload.longitude;
        if (isEdit) {
          await api(`/api/recycling-centers/${rc.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast(`${payload.name} updated`, 'ok');
        } else {
          await api('/api/recycling-centers', { method: 'POST', body: JSON.stringify(payload) });
          toast(`${payload.name} added`, 'ok');
        }
        await loadActiveView();
      },
    });
  }

  /* ---------------- 6. PROCESSING PLANTS VIEW ---------------- */
  async function loadProcessingView() {
    const f = state.filters.processing;
    const qs = new URLSearchParams(f).toString();
    const data = await api(`/api/processing-plants?${qs}`);
    const items = data.items || [];

    const el = document.getElementById('view-processing');
    el.innerHTML = `
      ${moduleHeader({ title: 'Waste Processing Plant Management', subtitle: 'Manage composting, biomethanation, WTE, and landfill facilities', addLabel: 'Add Plant', addId: 'btnAddPlant', exportDataset: 'processing_plants' })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex flex-wrap gap-2">
        <input id="ppSearch" value="${esc(f.search)}" placeholder="Search plant code, name, type..." class="ib h-8 px-3 border border-slate-200 rounded-lg text-[12px] flex-1 min-w-[180px] outline-none">
        <select id="ppZone" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Zones</option>${ZONES.map(z => `<option ${f.zone === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>
        <select id="ppStatus" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Status</option>${['operational', 'maintenance', 'offline'].map(s => `<option ${f.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
      </div>
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="tbl w-full text-[11.5px]">
            <thead><tr class="border-b bc border-slate-100">
              <th class="text-left px-4 py-2.5 text-[10px] uppercase text-slate-400">Plant</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Type</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Zone</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Load / Capacity</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Efficiency</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Status</th>
              <th class="text-right px-4 py-2.5 text-[10px] uppercase text-slate-400">Actions</th>
            </tr></thead>
            <tbody>
              ${items.length ? items.map(p => `<tr class="border-b bc border-slate-50 hover:bg-slate-50/50">
                <td class="px-4 py-2.5"><p class="font-bold tm text-slate-800">${esc(p.name)}</p><p class="text-[10px] text-slate-400">${esc(p.plant_code)}</p></td>
                <td class="px-3 py-2.5">${badge(p.plant_type, 'indigo')}</td>
                <td class="px-3 py-2.5">${esc(p.zone)}</td>
                <td class="px-3 py-2.5 font-semibold">${p.current_load_tons} / ${p.capacity_tons_day} T</td>
                <td class="px-3 py-2.5 font-bold text-emerald-600">${p.efficiency_pct}%</td>
                <td class="px-3 py-2.5">${statusBadge(p.status)}</td>
                <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                  <button class="pp-loc text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${p.id}" title="Locate on Map"><i class="fa-solid fa-location-crosshairs"></i></button>
                  <button class="pp-v text-slate-500 hover:text-slate-800 cursor-pointer px-1.5 py-1" data-id="${p.id}"><i class="fa-regular fa-eye"></i></button>
                  ${canMutate() ? `<button class="pp-e text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${p.id}"><i class="fa-regular fa-pen-to-square"></i></button>
                  <button class="pp-d text-rose-600 hover:text-rose-800 cursor-pointer px-1.5 py-1" data-id="${p.id}"><i class="fa-regular fa-trash-can"></i></button>` : ''}
                </td>
              </tr>`).join('') : `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">No processing plants found.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    el.querySelector('#ppSearch').addEventListener('change', e => { f.search = e.target.value; loadProcessingView(); });
    el.querySelector('#ppZone').addEventListener('change', e => { f.zone = e.target.value; loadProcessingView(); });
    el.querySelector('#ppStatus').addEventListener('change', e => { f.status = e.target.value; loadProcessingView(); });
    el.querySelector('#btnAddPlant')?.addEventListener('click', () => openPlantModal());
    el.querySelectorAll('.pp-loc').forEach(b => b.addEventListener('click', () => {
      const p = items.find(x => x.id === +b.dataset.id);
      if (p) locateOnMap(p.latitude, p.longitude, `${p.plant_code} — ${p.name}`);
    }));
    el.querySelectorAll('.pp-v').forEach(b => b.addEventListener('click', () => openPlantModal(items.find(x => x.id === +b.dataset.id), true)));
    el.querySelectorAll('.pp-e').forEach(b => b.addEventListener('click', () => openPlantModal(items.find(x => x.id === +b.dataset.id), false)));
    el.querySelectorAll('.pp-d').forEach(b => b.addEventListener('click', () => {
      const p = items.find(x => x.id === +b.dataset.id);
      if (p) openConfirm('Delete Processing Plant', `Delete ${p.name} (${p.plant_code})?`, async () => {
        await api(`/api/processing-plants/${p.id}`, { method: 'DELETE' });
        toast(`${p.name} deleted`, 'ok');
        await loadProcessingView();
      });
    }));
  }

  function openPlantModal(plant = null, readOnly = false) {
    const isEdit = !!plant;
    openFormModal({
      title: readOnly ? `Plant: ${plant.name}` : (isEdit ? `Edit ${plant.name}` : 'Add Processing Plant'),
      readOnly,
      coordPicker: true,
      initial: plant || { plant_type: 'Composting', zone: 'Pathardi', capacity_tons_day: 120, current_load_tons: 50, efficiency_pct: 88, status: 'operational' },
      fields: [
        { name: 'name', label: 'Plant Name', required: true, placeholder: 'Nashik Compost Unit' },
        { name: 'plant_type', label: 'Plant Type', type: 'select', options: ['Composting', 'Biomethanation', 'Waste-to-Energy', 'Sanitary Landfill', 'MRF'], required: true },
        { name: 'zone', label: 'Zone', type: 'select', options: ZONES, required: true },
        { name: 'status', label: 'Status', type: 'select', options: ['operational', 'maintenance', 'offline'], required: true },
        { name: 'address', label: 'Address', required: true, full: true, placeholder: 'Facility address in Nashik' },
        { name: 'capacity_tons_day', label: 'Capacity (T/day)', type: 'number', step: '1', min: 1, required: true },
        { name: 'current_load_tons', label: 'Current Load (T)', type: 'number', step: '1', min: 0, required: true },
        { name: 'efficiency_pct', label: 'Efficiency (%)', type: 'number', step: '0.5', min: 0, max: 100, required: true },
        { name: 'latitude', label: 'Latitude', type: 'number', step: '0.0001' },
        { name: 'longitude', label: 'Longitude', type: 'number', step: '0.0001' },
      ],
      submitLabel: isEdit ? 'Update Plant' : 'Add Plant',
      onSubmit: async payload => {
        if (payload.latitude === null) delete payload.latitude;
        if (payload.longitude === null) delete payload.longitude;
        if (isEdit) {
          await api(`/api/processing-plants/${plant.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast(`${payload.name} updated`, 'ok');
        } else {
          await api('/api/processing-plants', { method: 'POST', body: JSON.stringify(payload) });
          toast(`${payload.name} added`, 'ok');
        }
        await loadProcessingView();
      },
    });
  }

  /* ---------------- 7. VEHICLES & FLEET VIEW ---------------- */
  async function loadVehiclesView() {
    const f = state.filters.vehicles;
    const qs = new URLSearchParams(f).toString();
    const data = await api(`/api/vehicles?${qs}`);
    const items = data.items || [];
    state.refs.vehicles = items;

    const el = document.getElementById('view-vehicles');
    el.innerHTML = `
      ${moduleHeader({ title: 'Vehicle & Fleet Management', subtitle: 'Manage collection trucks, assigned drivers, and operational status', addLabel: 'Add Vehicle', addId: 'btnAddVeh', exportDataset: 'vehicles' })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex flex-wrap gap-2">
        <input id="vehSearch" value="${esc(f.search)}" placeholder="Search code, reg no, driver, zone..." class="ib h-8 px-3 border border-slate-200 rounded-lg text-[12px] flex-1 min-w-[180px] outline-none">
        <select id="vehZone" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Zones</option>${ZONES.map(z => `<option ${f.zone === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>
        <select id="vehStatus" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Status</option>${['en_route', 'returning', 'maintenance', 'idle'].map(s => `<option value="${s}" ${f.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select>
      </div>
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="tbl w-full text-[11.5px]">
            <thead><tr class="border-b bc border-slate-100">
              <th class="text-left px-4 py-2.5 text-[10px] uppercase text-slate-400">Vehicle</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Type</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Driver</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Assigned Zone</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Capacity</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Status</th>
              <th class="text-right px-4 py-2.5 text-[10px] uppercase text-slate-400">Actions</th>
            </tr></thead>
            <tbody>
              ${items.length ? items.map(v => `<tr class="border-b bc border-slate-50 hover:bg-slate-50/50">
                <td class="px-4 py-2.5"><p class="font-bold tm text-slate-800">${esc(v.vehicle_code)}</p><p class="text-[10px] text-slate-400">${esc(v.registration_no)}</p></td>
                <td class="px-3 py-2.5">${esc(v.vehicle_type)}</td>
                <td class="px-3 py-2.5"><p class="font-medium">${esc(v.driver_name)}</p><p class="text-[10px] text-slate-400">${esc(v.driver_phone)}</p></td>
                <td class="px-3 py-2.5">${esc(v.assigned_zone)}</td>
                <td class="px-3 py-2.5 font-semibold">${v.capacity_tons} T</td>
                <td class="px-3 py-2.5">${statusBadge(v.status)}</td>
                <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                  <button class="vh-v text-slate-500 hover:text-slate-800 cursor-pointer px-1.5 py-1" data-id="${v.id}"><i class="fa-regular fa-eye"></i></button>
                  ${canMutate() ? `<button class="vh-e text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${v.id}"><i class="fa-regular fa-pen-to-square"></i></button>
                  <button class="vh-d text-rose-600 hover:text-rose-800 cursor-pointer px-1.5 py-1" data-id="${v.id}"><i class="fa-regular fa-trash-can"></i></button>` : ''}
                </td>
              </tr>`).join('') : `<tr><td colspan="7" class="px-4 py-10 text-center text-slate-400">No vehicles found.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    el.querySelector('#vehSearch').addEventListener('change', e => { f.search = e.target.value; loadVehiclesView(); });
    el.querySelector('#vehZone').addEventListener('change', e => { f.zone = e.target.value; loadVehiclesView(); });
    el.querySelector('#vehStatus').addEventListener('change', e => { f.status = e.target.value; loadVehiclesView(); });
    el.querySelector('#btnAddVeh')?.addEventListener('click', () => openVehicleModal());
    el.querySelectorAll('.vh-v').forEach(b => b.addEventListener('click', () => openVehicleModal(items.find(x => x.id === +b.dataset.id), true)));
    el.querySelectorAll('.vh-e').forEach(b => b.addEventListener('click', () => openVehicleModal(items.find(x => x.id === +b.dataset.id), false)));
    el.querySelectorAll('.vh-d').forEach(b => b.addEventListener('click', () => {
      const v = items.find(x => x.id === +b.dataset.id);
      if (v) openConfirm('Delete Vehicle', `Delete vehicle ${v.vehicle_code} (${v.registration_no})?`, async () => {
        await api(`/api/vehicles/${v.id}`, { method: 'DELETE' });
        toast(`Vehicle ${v.vehicle_code} deleted`, 'ok');
        await loadRefs();
        await loadVehiclesView();
      });
    }));
  }

  function openVehicleModal(veh = null, readOnly = false) {
    const isEdit = !!veh;
    openFormModal({
      title: readOnly ? `Vehicle ${veh.vehicle_code}` : (isEdit ? `Edit ${veh.vehicle_code}` : 'Add Fleet Vehicle'),
      readOnly,
      initial: veh || { vehicle_type: 'Compactor', assigned_zone: 'Panchavati', capacity_tons: 8.0, status: 'idle' },
      fields: [
        { name: 'vehicle_code', label: 'Vehicle Code', required: true, placeholder: 'TR-11', disabled: isEdit },
        { name: 'registration_no', label: 'Registration No.', required: true, placeholder: 'MH-15-SW-1011' },
        { name: 'vehicle_type', label: 'Type', type: 'select', options: ['Compactor', 'Tipper', 'Mini Truck', 'Hazmat Van'], required: true },
        { name: 'assigned_zone', label: 'Assigned Zone', type: 'select', options: ZONES, required: true },
        { name: 'driver_name', label: 'Driver Name', required: true, placeholder: 'Full name' },
        { name: 'driver_phone', label: 'Driver Phone', required: true, placeholder: '+91-98230...' },
        { name: 'capacity_tons', label: 'Capacity (Tons)', type: 'number', step: '0.5', min: 0.5, required: true },
        { name: 'status', label: 'Status', type: 'select', options: [{ value: 'en_route', label: 'En Route' }, { value: 'returning', label: 'Returning' }, { value: 'idle', label: 'Idle' }, { value: 'maintenance', label: 'Maintenance' }], required: true },
      ],
      submitLabel: isEdit ? 'Update Vehicle' : 'Add Vehicle',
      onSubmit: async payload => {
        if (isEdit) {
          await api(`/api/vehicles/${veh.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast(`Vehicle ${veh.vehicle_code} updated`, 'ok');
        } else {
          await api('/api/vehicles', { method: 'POST', body: JSON.stringify(payload) });
          toast(`Vehicle ${payload.vehicle_code} added`, 'ok');
        }
        await loadRefs();
        await loadVehiclesView();
      },
    });
  }

  /* ---------------- 8. ALERTS & NOTIFICATIONS VIEW ---------------- */
  async function loadAlertsView() {
    const f = state.filters.alerts;
    const qs = new URLSearchParams(f).toString();
    const [alertsRes, notifRes] = await Promise.all([api(`/api/alerts?${qs}`), api('/api/notifications')]);
    const items = alertsRes.items || [];
    const notifs = notifRes.items || [];

    const extraBtns = canMutate() ? `
      <button id="btnEvalRules" class="h-8 px-3 bg-violet-600 hover:bg-violet-700 text-white rounded-lg flex items-center gap-1.5 text-[11px] font-bold cursor-pointer"><i class="fa-solid fa-shield-halved text-[10px]"></i>Run Rule Check</button>
    ` : '';

    const el = document.getElementById('view-alerts');
    el.innerHTML = `
      ${moduleHeader({ title: 'Alerts & Notifications', subtitle: 'Rule-based capacity/overdue alerts, operator broadcasts, and persistent notification log', addLabel: 'Broadcast Alert', addId: 'btnBroadcast', exportDataset: 'alerts', extraBtns })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex flex-wrap gap-2 items-center">
        <select id="alType" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Severities</option><option value="critical" ${f.alert_type === 'critical' ? 'selected' : ''}>Critical</option><option value="warning" ${f.alert_type === 'warning' ? 'selected' : ''}>Warning</option><option value="info" ${f.alert_type === 'info' ? 'selected' : ''}>Info</option></select>
        <select id="alStatus" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Status</option><option value="open" ${f.status === 'open' ? 'selected' : ''}>Open</option><option value="acknowledged" ${f.status === 'acknowledged' ? 'selected' : ''}>Acknowledged</option><option value="resolved" ${f.status === 'resolved' ? 'selected' : ''}>Resolved</option></select>
      </div>
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div class="lg:col-span-2 cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
          <div class="px-4 py-2.5 border-b bc border-slate-100 font-semibold text-[12px] tm">System & Broadcast Alerts (${items.length})</div>
          <div class="divide-y bc divide-slate-100">
            ${items.length ? items.map(a => `<div class="p-3.5 flex items-start justify-between gap-3">
              <div class="min-w-0">
                <div class="flex flex-wrap items-center gap-2 mb-1">
                  ${badge(a.alert_type.toUpperCase(), a.alert_type === 'critical' ? 'crit' : a.alert_type === 'warning' ? 'warn' : 'info')}
                  ${statusBadge(a.status)}
                  <span class="text-[10px] text-slate-400">${esc(a.zone)} • ${fmtDate(a.created_at)}</span>
                </div>
                <p class="text-[12px] font-bold tm text-slate-800">${esc(a.title)}</p>
                <p class="text-[11px] ts text-slate-500 mt-0.5">${esc(a.description)}</p>
              </div>
              ${canMutate() ? `<div class="flex items-center gap-1.5 flex-shrink-0">
                ${a.status === 'open' ? `<button class="al-ack px-2 py-1 text-[10px] font-bold bg-blue-50 text-blue-700 rounded cursor-pointer" data-id="${a.id}">Ack</button>` : ''}
                ${a.status !== 'resolved' ? `<button class="al-res px-2 py-1 text-[10px] font-bold bg-emerald-50 text-blue-700 rounded cursor-pointer" data-id="${a.id}">Resolve</button>` : ''}
                <button class="al-del text-rose-500 hover:text-rose-700 px-1.5 py-1 cursor-pointer" data-id="${a.id}"><i class="fa-regular fa-trash-can"></i></button>
              </div>` : ''}
            </div>`).join('') : '<div class="p-8 text-center text-slate-400 text-[12px]">No alerts match filters.</div>'}
          </div>
        </div>
        <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
          <div class="px-4 py-2.5 border-b bc border-slate-100 flex justify-between items-center">
            <span class="font-semibold text-[12px] tm">Notification Log</span>
            <button id="alMarkRead" class="text-[10px] font-semibold text-blue-600 hover:underline cursor-pointer">Mark all read</button>
          </div>
          <div class="max-h-[460px] overflow-y-auto csb divide-y bc divide-slate-100">
            ${notifs.length ? notifs.map(n => `<div class="p-3 ${n.is_read ? 'opacity-65' : ''}">
              <div class="flex justify-between text-[10px] text-slate-400 mb-0.5"><span>${esc(n.category.toUpperCase())}</span><span>${timeAgo(n.created_at)}</span></div>
              <p class="text-[11.5px] font-semibold tm text-slate-800">${esc(n.title)}</p>
              <p class="text-[10.5px] ts text-slate-500">${esc(n.message)}</p>
            </div>`).join('') : '<div class="p-6 text-center text-slate-400 text-[11px]">No notifications</div>'}
          </div>
        </div>
      </div>
    `;

    el.querySelector('#alType').addEventListener('change', e => { f.alert_type = e.target.value; loadAlertsView(); });
    el.querySelector('#alStatus').addEventListener('change', e => { f.status = e.target.value; loadAlertsView(); });
    el.querySelector('#btnBroadcast')?.addEventListener('click', openBroadcastModal);
    el.querySelector('#btnEvalRules')?.addEventListener('click', async () => {
      try {
        const res = await api('/api/alerts/evaluate', { method: 'POST' });
        toast(`Rule check done: ${res.created?.length || 0} new alert(s), ${res.overdue_marked || 0} marked overdue`, 'ok');
        await loadAlertsView();
        await refreshNotifications();
      } catch (err) { toast(err.message, 'err'); }
    });
    el.querySelector('#alMarkRead').addEventListener('click', async () => {
      await api('/api/notifications/mark-read', { method: 'POST' });
      toast('All notifications marked read', 'ok');
      await loadAlertsView();
      await refreshNotifications();
    });
    el.querySelectorAll('.al-ack').forEach(b => b.addEventListener('click', async () => {
      await api(`/api/alerts/${b.dataset.id}/acknowledge`, { method: 'POST' });
      toast('Alert acknowledged', 'ok');
      await loadAlertsView();
    }));
    el.querySelectorAll('.al-res').forEach(b => b.addEventListener('click', async () => {
      await api(`/api/alerts/${b.dataset.id}/resolve`, { method: 'POST' });
      toast('Alert resolved', 'ok');
      await loadAlertsView();
    }));
    el.querySelectorAll('.al-del').forEach(b => b.addEventListener('click', () => {
      openConfirm('Delete Alert', 'Remove this alert record permanently?', async () => {
        await api(`/api/alerts/${b.dataset.id}`, { method: 'DELETE' });
        toast('Alert deleted', 'ok');
        await loadAlertsView();
      });
    }));
  }

  function openBroadcastModal() {
    openFormModal({
      title: 'Broadcast Operational Alert',
      initial: { alert_type: 'warning', zone: 'All Zones' },
      fields: [
        { name: 'alert_type', label: 'Severity', type: 'select', options: ['info', 'warning', 'critical'], required: true },
        { name: 'zone', label: 'Target Zone', type: 'select', options: ['All Zones', ...ZONES], required: true },
        { name: 'title', label: 'Alert Title', required: true, full: true, placeholder: 'e.g. Heavy Rain Route Advisory' },
        { name: 'description', label: 'Message', type: 'textarea', required: true, full: true, placeholder: 'Operational instructions for zone crews...' },
      ],
      submitLabel: 'Send Broadcast',
      onSubmit: async payload => {
        await api('/api/alerts', { method: 'POST', body: JSON.stringify(payload) });
        toast('Broadcast alert published', 'ok');
        await loadActiveView();
        await refreshNotifications();
      },
    });
  }

  /* ---------------- 9. ANALYTICS & REPORTS VIEW ---------------- */
  async function loadAnalyticsView() {
    const data = await api('/api/analytics');
    const s = data.summary;
    const fac = data.facilities;

    const el = document.getElementById('view-analytics');
    const printBtn = `<button id="btnPrintReport" class="h-8 px-3 bg-slate-900 hover:bg-slate-800 text-white rounded-lg flex items-center gap-1.5 text-[11px] font-bold cursor-pointer"><i class="fa-solid fa-print text-[10px]"></i>Print / Save PDF</button>`;
    el.innerHTML = `
      ${moduleHeader({ title: 'Analytics & Reports', subtitle: 'Real-time operational metrics computed directly from database records', exportDataset: 'full_audit', extraBtns: printBtn })}
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3.5">
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80"><p class="text-[10px] font-bold text-slate-400 uppercase">Bins (Active / Total)</p><p class="text-xl font-extrabold tm mt-1">${s.active_bins} / ${s.total_bins}</p><p class="text-[10.5px] text-slate-500 mt-1">Avg Fill: <b>${s.avg_fill_level}%</b> • Full: <b class="text-rose-600">${s.full_bins}</b></p></div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80"><p class="text-[10px] font-bold text-slate-400 uppercase">Collections (Done / Pend)</p><p class="text-xl font-extrabold tm mt-1">${s.completed_collections} / ${s.pending_collections}</p><p class="text-[10.5px] text-slate-500 mt-1">Total: ${s.total_collections} • Overdue: <b class="text-amber-600">${s.overdue_collections}</b></p></div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80"><p class="text-[10px] font-bold text-slate-400 uppercase">Facility Processing</p><p class="text-xl font-extrabold tm mt-1">${fac.recycling_processed_today} T/day</p><p class="text-[10.5px] text-slate-500 mt-1">Plant Avg Eff: <b class="text-emerald-600">${fac.plant_avg_efficiency}%</b></p></div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80"><p class="text-[10px] font-bold text-slate-400 uppercase">Fleet & Complaints</p><p class="text-xl font-extrabold tm mt-1">${s.vehicle_utilization_pct}% Util.</p><p class="text-[10.5px] text-slate-500 mt-1">${s.total_vehicles} vehicles • ${s.total_complaints} complaints</p></div>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80"><h3 class="text-[12.5px] font-bold tm mb-3">Waste Collected Over Last 7 Days (Tons)</h3><div class="h-60"><canvas id="anTimeChart"></canvas></div></div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80"><h3 class="text-[12.5px] font-bold tm mb-3">Waste Collection by Nashik Zone (Tons)</h3><div class="h-60"><canvas id="anAreaChart"></canvas></div></div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80"><h3 class="text-[12.5px] font-bold tm mb-3">Recycling & Plant Capacity vs Current Load (T/day)</h3><div class="h-56"><canvas id="anFacChart"></canvas></div></div>
        <div class="cd sw-card bg-white p-5 rounded-2xl border border-slate-200/80"><h3 class="text-[12.5px] font-bold tm mb-3">Citizen Complaints by Status</h3><div class="h-56"><canvas id="anCmpChart"></canvas></div></div>
      </div>
    `;

    ['anTime', 'anArea', 'anFac', 'anCmp'].forEach(k => { if (state.charts[k]) state.charts[k].destroy(); });

    state.charts.anTime = new Chart(document.getElementById('anTimeChart').getContext('2d'), {
      type: 'line',
      data: {
        labels: data.over_time.map(x => x.date),
        datasets: [{ label: 'Tons Collected', data: data.over_time.map(x => x.tons), borderColor: '#2563eb', backgroundColor: 'rgba(37,99,235,0.12)', fill: true, tension: 0.3 }],
      },
      options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } },
    });

    state.charts.anArea = new Chart(document.getElementById('anAreaChart').getContext('2d'), {
      type: 'bar',
      data: {
        labels: data.by_area.map(x => x.zone),
        datasets: [{ label: 'Tons Collected', data: data.by_area.map(x => x.tons), backgroundColor: '#6366f1', borderRadius: 6 }],
      },
      options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } },
    });

    state.charts.anFac = new Chart(document.getElementById('anFacChart').getContext('2d'), {
      type: 'bar',
      data: {
        labels: ['Recycling Centers', 'Processing Plants'],
        datasets: [
          { label: 'Capacity (T/day)', data: [fac.recycling_capacity_tpd, fac.plant_capacity_tpd], backgroundColor: '#cbd5e1', borderRadius: 6 },
          { label: 'Current Load (T/day)', data: [fac.recycling_used_tpd, fac.plant_current_load], backgroundColor: '#0d9488', borderRadius: 6 },
        ],
      },
      options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true } } },
    });

    const cs = data.complaints.by_status;
    state.charts.anCmp = new Chart(document.getElementById('anCmpChart').getContext('2d'), {
      type: 'doughnut',
      data: {
        labels: ['Open', 'In Progress', 'Resolved', 'Rejected'],
        datasets: [{ data: [cs.open || 0, cs.in_progress || 0, cs.resolved || 0, cs.rejected || 0], backgroundColor: ['#ef4444', '#3b82f6', '#22c55e', '#94a3b8'], borderWidth: 0 }],
      },
      options: { cutout: '65%', responsive: true, maintainAspectRatio: false },
    });
    el.querySelector('#btnPrintReport')?.addEventListener('click', () => window.print());
  }

  /* ---------------- 10. CITIZEN COMPLAINTS VIEW ---------------- */
  async function loadComplaintsView() {
    const f = state.filters.complaints;
    const qs = new URLSearchParams(f).toString();
    const data = await api(`/api/complaints?${qs}`);
    const items = data.items || [];

    const el = document.getElementById('view-complaints');
    const title = isCitizen() ? 'My Waste Complaints' : 'Citizen Complaint Management';
    const subtitle = isCitizen() ? 'Track all issues you have submitted to Nashik Municipal Corporation' : 'Track, assign, and resolve Nashik citizen waste grievances';
    el.innerHTML = `
      ${moduleHeader({ title, subtitle, addLabel: 'Submit Complaint', addId: 'btnAddCmp', exportDataset: isCitizen() ? '' : 'complaints' })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex flex-wrap gap-2">
        <input id="cmpSearch" value="${esc(f.search)}" placeholder="Search ticket, citizen, location..." class="ib h-8 px-3 border border-slate-200 rounded-lg text-[12px] flex-1 min-w-[180px] outline-none">
        <select id="cmpZone" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Zones</option>${ZONES.map(z => `<option ${f.zone === z ? 'selected' : ''}>${esc(z)}</option>`).join('')}</select>
        <select id="cmpStatus" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Status</option>${['open', 'in_progress', 'resolved', 'rejected'].map(s => `<option value="${s}" ${f.status === s ? 'selected' : ''}>${s.replace('_', ' ')}</option>`).join('')}</select>
        <select id="cmpPrio" class="ib h-8 px-2.5 border border-slate-200 rounded-lg text-[11.5px] bg-white"><option value="">All Priorities</option>${['Low', 'Medium', 'High', 'Urgent'].map(p => `<option ${f.priority === p ? 'selected' : ''}>${p}</option>`).join('')}</select>
      </div>
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="tbl w-full text-[11.5px]">
            <thead><tr class="border-b bc border-slate-100">
              <th class="text-left px-4 py-2.5 text-[10px] uppercase text-slate-400">Ticket</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Citizen</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Category & Location</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Priority</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Status</th>
              <th class="text-right px-4 py-2.5 text-[10px] uppercase text-slate-400">Actions</th>
            </tr></thead>
            <tbody>
              ${items.length ? items.map(c => `<tr class="border-b bc border-slate-50 hover:bg-slate-50/50">
                <td class="px-4 py-2.5"><p class="font-bold tm text-slate-800">${esc(c.ticket_code)}</p><p class="text-[10px] text-slate-400">${fmtDate(c.created_at)}</p></td>
                <td class="px-3 py-2.5"><p class="font-medium">${esc(c.citizen_name)}</p><p class="text-[10px] text-slate-400">${esc(c.citizen_phone)}</p></td>
                <td class="px-3 py-2.5"><p class="font-semibold">${esc(c.category)}</p><p class="text-[10px] text-slate-500">${esc(c.location)}, ${esc(c.zone)}</p></td>
                <td class="px-3 py-2.5">${badge(c.priority, c.priority === 'Urgent' ? 'crit' : c.priority === 'High' ? 'warn' : 'slate')}</td>
                <td class="px-3 py-2.5">${statusBadge(c.status)}</td>
                <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                  <button class="cm-v text-slate-500 hover:text-slate-800 cursor-pointer px-1.5 py-1" data-id="${c.id}"><i class="fa-regular fa-eye"></i></button>
                  ${canMutate() ? `<button class="cm-e text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${c.id}"><i class="fa-regular fa-pen-to-square"></i></button>
                  <button class="cm-d text-rose-600 hover:text-rose-800 cursor-pointer px-1.5 py-1" data-id="${c.id}"><i class="fa-regular fa-trash-can"></i></button>` : ''}
                </td>
              </tr>`).join('') : `<tr><td colspan="6" class="px-4 py-10 text-center text-slate-400">No citizen complaints match filters.</td></tr>`}
            </tbody>
          </table>
        </div>
      </div>
    `;

    // Note: allow any logged-in user to submit a complaint
    el.querySelector('#cmpSearch').addEventListener('change', e => { f.search = e.target.value; loadComplaintsView(); });
    el.querySelector('#cmpZone').addEventListener('change', e => { f.zone = e.target.value; loadComplaintsView(); });
    el.querySelector('#cmpStatus').addEventListener('change', e => { f.status = e.target.value; loadComplaintsView(); });
    el.querySelector('#cmpPrio').addEventListener('change', e => { f.priority = e.target.value; loadComplaintsView(); });
    el.querySelector('#btnAddCmp')?.addEventListener('click', () => openComplaintModal(isCitizen() ? { citizen_name: state.user.full_name, zone: state.user.zone || 'Panchavati', category: 'Overflowing Bin', priority: 'Medium' } : null));
    el.querySelectorAll('.cm-v').forEach(b => b.addEventListener('click', () => openComplaintModal(items.find(x => x.id === +b.dataset.id), true)));
    el.querySelectorAll('.cm-e').forEach(b => b.addEventListener('click', () => openComplaintModal(items.find(x => x.id === +b.dataset.id), false)));
    el.querySelectorAll('.cm-d').forEach(b => b.addEventListener('click', () => {
      const c = items.find(x => x.id === +b.dataset.id);
      if (c) openConfirm('Delete Complaint', `Delete ticket ${c.ticket_code}?`, async () => {
        await api(`/api/complaints/${c.id}`, { method: 'DELETE' });
        toast(`Complaint ${c.ticket_code} deleted`, 'ok');
        await loadComplaintsView();
      });
    }));
  }

  function openComplaintModal(cmp = null, readOnly = false) {
    const isEdit = !!(cmp && cmp.id);
    const binOpts = [{ value: '', label: 'Not linked' }, ...state.refs.bins.map(b => ({ value: b.id, label: `${b.bin_code} (${b.zone})` }))];
    const fields = isEdit ? [
      { name: 'ticket_code', label: 'Ticket Code', disabled: true },
      { name: 'status', label: 'Status', type: 'select', options: ['open', 'in_progress', 'resolved', 'rejected'], required: true },
      { name: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Medium', 'High', 'Urgent'], required: true },
      { name: 'zone', label: 'Zone', type: 'select', options: ZONES, required: true },
      { name: 'location', label: 'Location', required: true, full: true },
      { name: 'description', label: 'Description', type: 'textarea', required: true, full: true },
      { name: 'resolution_notes', label: 'Resolution Notes', type: 'textarea', full: true, placeholder: 'Action taken by NMC crew...' },
    ] : [
      { name: 'citizen_name', label: 'Citizen Name', required: true, placeholder: 'Full name' },
      { name: 'citizen_phone', label: 'Phone Number', required: true, placeholder: '+91-98...' },
      { name: 'zone', label: 'Zone', type: 'select', options: ZONES, required: true },
      { name: 'category', label: 'Category', type: 'select', options: ['Overflowing Bin', 'Missed Collection', 'Illegal Dumping', 'Damaged Bin', 'Odor / Hygiene', 'Other'], required: true },
      { name: 'location', label: 'Location / Landmark', required: true, full: true, placeholder: 'Street or chowk name' },
      { name: 'bin_id', label: 'Related Bin (Optional)', type: 'select', options: binOpts, nullable: true },
      { name: 'priority', label: 'Priority', type: 'select', options: ['Low', 'Medium', 'High', 'Urgent'], required: true },
      { name: 'description', label: 'Description', type: 'textarea', required: true, full: true, placeholder: 'Describe the issue...' },
    ];

    openFormModal({
      title: readOnly ? `Ticket ${cmp.ticket_code}` : (isEdit ? `Manage ${cmp.ticket_code}` : 'Submit Citizen Complaint'),
      readOnly,
      initial: cmp || { zone: 'Panchavati', category: 'Overflowing Bin', priority: 'Medium' },
      fields,
      submitLabel: isEdit ? 'Update Ticket' : 'Submit Ticket',
      onSubmit: async payload => {
        if (payload.bin_id !== undefined) payload.bin_id = payload.bin_id ? Number(payload.bin_id) : null;
        if (isEdit) {
          await api(`/api/complaints/${cmp.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast(`Ticket ${cmp.ticket_code} updated`, 'ok');
        } else {
          await api('/api/complaints', { method: 'POST', body: JSON.stringify(payload) });
          toast('Citizen complaint submitted', 'ok');
        }
        await loadActiveView();
        await refreshNotifications();
      },
    });
  }

  /* ---------------- 11. USER MANAGEMENT VIEW ---------------- */
  async function loadUsersView() {
    const el = document.getElementById('view-users');
    if (!isAdmin()) {
      el.innerHTML = `<div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-10 text-center">
        <i class="fa-solid fa-lock text-2xl text-slate-300 mb-2"></i>
        <h3 class="text-sm font-bold tm text-slate-800">Administrator Access Required</h3>
        <p class="text-[12px] text-slate-500 mt-1">Only administrators can manage user accounts and roles.</p>
      </div>`;
      return;
    }

    const f = state.filters.users;
    const data = await api(`/api/users?search=${encodeURIComponent(f.search)}`);
    const items = data.items || [];

    el.innerHTML = `
      ${moduleHeader({ title: 'User Management', subtitle: 'Manage administrator, operator, and auditor accounts', addLabel: 'Add User', addId: 'btnAddUser' })}
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-3 flex gap-2">
        <input id="usrSearch" value="${esc(f.search)}" placeholder="Search username, full name, email..." class="ib h-8 px-3 border border-slate-200 rounded-lg text-[12px] flex-1 outline-none">
      </div>
      <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 overflow-hidden">
        <div class="overflow-x-auto">
          <table class="tbl w-full text-[11.5px]">
            <thead><tr class="border-b bc border-slate-100">
              <th class="text-left px-4 py-2.5 text-[10px] uppercase text-slate-400">User</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Email</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Role</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Zone</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Status</th>
              <th class="text-left px-3 py-2.5 text-[10px] uppercase text-slate-400">Last Login</th>
              <th class="text-right px-4 py-2.5 text-[10px] uppercase text-slate-400">Actions</th>
            </tr></thead>
            <tbody>
              ${items.map(u => `<tr class="border-b bc border-slate-50 hover:bg-slate-50/50">
                <td class="px-4 py-2.5"><p class="font-bold tm text-slate-800">${esc(u.full_name)}</p><p class="text-[10px] text-slate-400">@${esc(u.username)}</p></td>
                <td class="px-3 py-2.5">${esc(u.email)}</td>
                <td class="px-3 py-2.5">${badge(u.role.toUpperCase(), u.role === 'admin' ? 'indigo' : u.role === 'operator' ? 'ok' : 'slate')}</td>
                <td class="px-3 py-2.5">${esc(u.zone)}</td>
                <td class="px-3 py-2.5">${statusBadge(u.status)}</td>
                <td class="px-3 py-2.5 text-[10.5px] text-slate-500">${fmtDate(u.last_login)}</td>
                <td class="px-4 py-2.5 text-right whitespace-nowrap space-x-1">
                  <button class="us-e text-blue-600 hover:text-blue-800 cursor-pointer px-1.5 py-1" data-id="${u.id}"><i class="fa-regular fa-pen-to-square"></i></button>
                  ${u.id !== state.user.id ? `<button class="us-d text-rose-600 hover:text-rose-800 cursor-pointer px-1.5 py-1" data-id="${u.id}"><i class="fa-regular fa-trash-can"></i></button>` : ''}
                </td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    el.querySelector('#usrSearch').addEventListener('change', e => { f.search = e.target.value; loadUsersView(); });
    el.querySelector('#btnAddUser')?.addEventListener('click', () => openUserModal());
    el.querySelectorAll('.us-e').forEach(b => b.addEventListener('click', () => openUserModal(items.find(x => x.id === +b.dataset.id))));
    el.querySelectorAll('.us-d').forEach(b => b.addEventListener('click', () => {
      const u = items.find(x => x.id === +b.dataset.id);
      if (u) openConfirm('Delete User', `Delete account @${u.username}?`, async () => {
        await api(`/api/users/${u.id}`, { method: 'DELETE' });
        toast(`User @${u.username} deleted`, 'ok');
        await loadUsersView();
      });
    }));
  }

  function openUserModal(usr = null) {
    const isEdit = !!usr;
    openFormModal({
      title: isEdit ? `Edit User @${usr.username}` : 'Create New User',
      initial: usr || { role: 'operator', zone: 'All Zones', status: 'active' },
      fields: [
        { name: 'username', label: 'Username', required: !isEdit, disabled: isEdit, placeholder: 'operator2' },
        { name: 'full_name', label: 'Full Name', required: true, placeholder: 'Full name' },
        { name: 'email', label: 'Email', type: 'email', required: true, placeholder: 'user@nashiksmartwaste.gov.in' },
        { name: 'password', label: isEdit ? 'New Password (leave blank to keep)' : 'Password (min 6 chars)', type: 'password', required: !isEdit, omitIfEmpty: isEdit },
        { name: 'role', label: 'Role', type: 'select', options: ['admin', 'operator', 'viewer', 'citizen'], required: true },
        { name: 'zone', label: 'Assigned Zone', type: 'select', options: ['All Zones', ...ZONES], required: true },
        { name: 'status', label: 'Status', type: 'select', options: ['active', 'inactive'], full: true, required: true },
      ],
      submitLabel: isEdit ? 'Update User' : 'Create User',
      onSubmit: async payload => {
        if (isEdit) {
          await api(`/api/users/${usr.id}`, { method: 'PUT', body: JSON.stringify(payload) });
          toast(`User @${usr.username} updated`, 'ok');
        } else {
          await api('/api/users', { method: 'POST', body: JSON.stringify(payload) });
          toast(`User @${payload.username} created`, 'ok');
        }
        await loadUsersView();
      },
    });
  }

  /* ---------------- 12. SETTINGS VIEW ---------------- */
  async function loadSettingsView() {
    const data = await api('/api/settings');
    const cfg = data.map || {};
    const el = document.getElementById('view-settings');
    el.innerHTML = `
      ${moduleHeader({ title: 'System Settings', subtitle: 'Configure alert thresholds, operational parameters, and municipal metadata' })}
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <form id="settingsForm" class="lg:col-span-2 cd sw-card bg-white rounded-2xl border border-slate-200/80 p-5 space-y-4">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div class="sm:col-span-2">
              <label class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-1">Municipality / Authority Name</label>
              <input name="municipality_name" value="${esc(cfg.municipality_name || 'Nashik Municipal Corporation')}" ${isAdmin() ? '' : 'disabled'} class="mi w-full h-9 px-3 border border-slate-200 rounded-lg text-[12px]">
            </div>
            <div>
              <label class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-1">Critical Fill Threshold (%)</label>
              <input type="number" min="50" max="100" name="bin_fill_critical_threshold" value="${esc(cfg.bin_fill_critical_threshold || 85)}" ${isAdmin() ? '' : 'disabled'} class="mi w-full h-9 px-3 border border-slate-200 rounded-lg text-[12px]">
            </div>
            <div>
              <label class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-1">Warning Fill Threshold (%)</label>
              <input type="number" min="20" max="95" name="bin_fill_warning_threshold" value="${esc(cfg.bin_fill_warning_threshold || 65)}" ${isAdmin() ? '' : 'disabled'} class="mi w-full h-9 px-3 border border-slate-200 rounded-lg text-[12px]">
            </div>
            <div>
              <label class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-1">Collection Overdue Window (Hours)</label>
              <input type="number" min="1" max="72" name="collection_overdue_hours" value="${esc(cfg.collection_overdue_hours || 4)}" ${isAdmin() ? '' : 'disabled'} class="mi w-full h-9 px-3 border border-slate-200 rounded-lg text-[12px]">
            </div>
            <div>
              <label class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-1">2026 Diversion Target (%)</label>
              <input type="number" min="10" max="100" name="recycling_target_pct" value="${esc(cfg.recycling_target_pct || 78)}" ${isAdmin() ? '' : 'disabled'} class="mi w-full h-9 px-3 border border-slate-200 rounded-lg text-[12px]">
            </div>
            <div class="sm:col-span-2">
              <label class="text-[10px] font-bold text-slate-500 uppercase tracking-wider block mb-1">Automatic Alert Rule Evaluation</label>
              <select name="auto_alert_rules" ${isAdmin() ? '' : 'disabled'} class="mi w-full h-9 px-3 border border-slate-200 rounded-lg text-[12px] bg-white">
                <option value="true" ${cfg.auto_alert_rules === 'true' ? 'selected' : ''}>Enabled (Recommended)</option>
                <option value="false" ${cfg.auto_alert_rules === 'false' ? 'selected' : ''}>Disabled</option>
              </select>
            </div>
          </div>
          ${isAdmin() ? `<div class="pt-2 flex justify-end"><button type="submit" class="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-[12px] font-bold rounded-lg cursor-pointer">Save Settings & Re-evaluate Rules</button></div>` : `<p class="text-[11px] text-amber-600 font-medium">Read-only: Administrator role required to modify system settings.</p>`}
        </form>
        <div class="cd sw-card bg-white rounded-2xl border border-slate-200/80 p-5 space-y-3">
          <h3 class="text-[13px] font-bold tm text-slate-800">Active Session</h3>
          <div class="text-[11.5px] space-y-2 ts text-slate-600">
            <p><span class="text-slate-400 block text-[10px] uppercase font-bold">Signed In As</span><b class="tm">${esc(state.user.full_name)}</b> (@${esc(state.user.username)})</p>
            <p><span class="text-slate-400 block text-[10px] uppercase font-bold">Role</span>${esc(state.user.role.toUpperCase())}</p>
            <p><span class="text-slate-400 block text-[10px] uppercase font-bold">Assigned Zone</span>${esc(state.user.zone)}</p>
            <p><span class="text-slate-400 block text-[10px] uppercase font-bold">Email</span>${esc(state.user.email)}</p>
          </div>
        </div>
      </div>
    `;

    el.querySelector('#settingsForm').addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const settings = {};
      for (const [k, v] of fd.entries()) settings[k] = String(v).trim();
      try {
        await api('/api/settings', { method: 'PUT', body: JSON.stringify({ settings }) });
        toast('Settings saved & alert rules evaluated', 'ok');
        await loadSettingsView();
        await refreshNotifications();
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  /* ---------------- GLOBAL EVENT BINDINGS ---------------- */
  function bindStaticHandlers() {
    // Sidebar toggle
    const sb = document.getElementById('sb');
    const ov = document.getElementById('mobOv');
    const mob = () => window.innerWidth <= 768;
    document.getElementById('sbTog').addEventListener('click', () => {
      if (mob()) {
        sb.classList.toggle('mopen');
        ov.classList.toggle('on');
      } else {
        sb.classList.toggle('shut');
        setTimeout(() => { if (state.map) state.map.invalidateSize(); }, 280);
      }
    });
    ov.addEventListener('click', () => { sb.classList.remove('mopen'); ov.classList.remove('on'); });

    document.querySelectorAll('.sb-item').forEach(item => {
      item.addEventListener('click', e => {
        e.preventDefault();
        navigateTo(item.dataset.p);
      });
    });

    // Global Search
    const sIn = document.getElementById('sIn');
    const sDrop = document.getElementById('sDrop');
    let searchTimer = null;
    sIn.addEventListener('input', () => {
      clearTimeout(searchTimer);
      const q = sIn.value.trim();
      if (q.length < 2) { sDrop.classList.remove('open'); return; }
      searchTimer = setTimeout(async () => {
        try {
          const data = await api(`/api/dashboard/search?q=${encodeURIComponent(q)}`);
          const items = data.items || [];
          sDrop.innerHTML = items.length ? items.map(x => `
            <div class="ddi flex items-center gap-2 px-3 py-2 text-[11px] cursor-pointer hover:bg-slate-50" data-mod="${esc(x.module)}">
              <i class="fa-solid ${esc(x.icon)} text-slate-400 w-3.5 text-center text-[10px]"></i>
              <span class="font-semibold tm text-slate-700">${esc(x.label)}</span>
              <span class="ml-auto text-slate-400 truncate max-w-[140px]">${esc(x.meta)}</span>
            </div>
          `).join('') : '<div class="px-3 py-2 text-[11px] text-slate-400 text-center">No matching records</div>';
          sDrop.classList.add('open');
        } catch {}
      }, 200);
    });
    sDrop.addEventListener('click', e => {
      const row = e.target.closest('.ddi');
      if (row && row.dataset.mod) {
        sIn.value = '';
        sDrop.classList.remove('open');
        navigateTo(row.dataset.mod);
      }
    });

    // Theme toggle
    document.getElementById('dkTog').addEventListener('click', () => {
      document.body.classList.toggle('dk');
      const ic = document.getElementById('dkTog').querySelector('i');
      ic.classList.toggle('fa-moon');
      ic.classList.toggle('fa-sun');
      setTimeout(() => { if (state.map) state.map.invalidateSize(); }, 300);
    });

    // Notifications & User dropdown
    const nBtn = document.getElementById('nBtn');
    const nPanel = document.getElementById('nPanel');
    const uBtn = document.getElementById('userMenuBtn');
    const uDrop = document.getElementById('userDropdown');
    nBtn.addEventListener('click', e => { e.stopPropagation(); uDrop.classList.remove('open'); nPanel.classList.toggle('open'); });
    uBtn.addEventListener('click', e => { e.stopPropagation(); nPanel.classList.remove('open'); uDrop.classList.toggle('open'); });
    document.getElementById('nClear').addEventListener('click', async e => {
      e.stopPropagation();
      await api('/api/notifications/mark-read', { method: 'POST' });
      await refreshNotifications();
      toast('Notifications marked read', 'ok');
    });
    document.getElementById('goSettingsBtn').addEventListener('click', () => { uDrop.classList.remove('open'); navigateTo('settings'); });
    document.getElementById('changePwdBtn').addEventListener('click', () => {
      uDrop.classList.remove('open');
      openFormModal({
        title: 'Change Your Password',
        fields: [
          { name: 'current_password', label: 'Current Password', type: 'password', required: true, full: true },
          { name: 'new_password', label: 'New Password (min 6 chars)', type: 'password', required: true },
          { name: 'confirm_password', label: 'Confirm New Password', type: 'password', required: true },
        ],
        submitLabel: 'Update Password',
        onSubmit: async payload => {
          if (payload.new_password !== payload.confirm_password) {
            throw new Error('New password and confirmation do not match');
          }
          await api('/api/auth/change-password', {
            method: 'POST',
            body: JSON.stringify({
              current_password: payload.current_password,
              new_password: payload.new_password,
            }),
          });
          toast('Password updated successfully', 'ok');
        },
      });
    });

    // Staff Login vs Citizen Login & Registration Tabs
    const tabStaffBtn = document.getElementById('tabStaffLogin');
    const tabCitBtn = document.getElementById('tabCitizenLogin');
    const staffForm = document.getElementById('loginForm');
    const citLoginForm = document.getElementById('citizenLoginForm');
    const citRegForm = document.getElementById('citizenRegForm');
    const activeTabCls = 'py-2 px-3 rounded-lg text-[12px] font-bold bg-white text-slate-900 shadow-sm cursor-pointer transition-all flex items-center justify-center gap-1.5';
    const inactiveTabCls = 'py-2 px-3 rounded-lg text-[12px] font-semibold text-slate-500 hover:text-slate-800 cursor-pointer transition-all flex items-center justify-center gap-1.5';

    tabStaffBtn?.addEventListener('click', () => {
      citLoginForm?.classList.add('hidden');
      citRegForm?.classList.add('hidden');
      staffForm?.classList.remove('hidden');
      tabStaffBtn.className = activeTabCls;
      if (tabCitBtn) tabCitBtn.className = inactiveTabCls;
    });
    tabCitBtn?.addEventListener('click', () => {
      staffForm?.classList.add('hidden');
      citRegForm?.classList.add('hidden');
      citLoginForm?.classList.remove('hidden');
      tabCitBtn.className = activeTabCls;
      if (tabStaffBtn) tabStaffBtn.className = inactiveTabCls;
    });
    document.getElementById('openCitRegBtn')?.addEventListener('click', () => {
      citLoginForm?.classList.add('hidden');
      citRegForm?.classList.remove('hidden');
      document.getElementById('citRegErr')?.classList.add('hidden');
    });
    document.getElementById('backToCitLoginBtn')?.addEventListener('click', () => {
      citRegForm?.classList.add('hidden');
      citLoginForm?.classList.remove('hidden');
    });

    const wirePassToggle = (btnId, inputId) => {
      document.getElementById(btnId)?.addEventListener('click', e => {
        const inp = document.getElementById(inputId);
        const icon = e.currentTarget.querySelector('i');
        if (inp.type === 'password') {
          inp.type = 'text';
          icon.className = 'fa-regular fa-eye-slash text-xs';
        } else {
          inp.type = 'password';
          icon.className = 'fa-regular fa-eye text-xs';
        }
      });
    };
    wirePassToggle('toggleLoginPass', 'loginPass');
    wirePassToggle('toggleCitPass', 'citPass');

    // Citizen Sign In
    citLoginForm?.addEventListener('submit', async e => {
      e.preventDefault();
      const errBox = document.getElementById('citLoginErr');
      const errTxt = document.getElementById('citLoginErrTxt');
      const btn = document.getElementById('citLoginBtn');
      errBox.classList.add('hidden');
      btn.disabled = true;
      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i><span>Signing in...</span>';
      try {
        const username = document.getElementById('citUser').value.trim();
        const password = document.getElementById('citPass').value;
        const data = await api('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({ username, password }),
        });
        state.user = data.user;
        document.getElementById('citPass').value = '';
        hideLogin();
        applyUserChrome();
        toast(`Welcome, ${state.user.full_name}`, 'ok');
        await initAfterAuth();
      } catch (err) {
        errTxt.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<span>Sign In to Citizen Portal</span><i class="fa-solid fa-arrow-right text-xs"></i>';
      }
    });

    // Citizen Self-Registration
    citRegForm?.addEventListener('submit', async e => {
      e.preventDefault();
      const errBox = document.getElementById('citRegErr');
      const btn = document.getElementById('citRegBtn');
      errBox.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = 'Creating account...';
      try {
        const fd = new FormData(citRegForm);
        const body = Object.fromEntries(fd.entries());
        body.username = String(body.username || '').trim().replace(/\s+/g, '_');
        const data = await api('/api/auth/register-citizen', {
          method: 'POST',
          body: JSON.stringify(body),
        });
        state.user = data.user;
        citRegForm.reset();
        hideLogin();
        applyUserChrome();
        toast(`Citizen account created! Welcome, ${state.user.full_name}`, 'ok');
        await initAfterAuth();
      } catch (err) {
        errBox.textContent = err.message;
        errBox.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Register & Enter Portal';
      }
    });

    document.addEventListener('click', e => {
      if (!e.target.closest('#sIn') && !e.target.closest('#sDrop')) sDrop.classList.remove('open');
      if (!e.target.closest('#nPanel') && !e.target.closest('#nBtn')) nPanel.classList.remove('open');
      if (!e.target.closest('#userDropdown') && !e.target.closest('#userMenuBtn')) uDrop.classList.remove('open');
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); sIn?.focus(); }
      if (e.key === 'Escape') {
        closeAllModals();
        sDrop?.classList.remove('open');
        nPanel?.classList.remove('open');
        uDrop?.classList.remove('open');
      }
    });

    // Clock
    const uClk = () => {
      document.getElementById('clock').textContent = new Date().toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    };
    uClk();
    setInterval(uClk, 1000);
    document.getElementById('dateD').textContent = new Date().toLocaleDateString('en-IN', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' });

    // Dashboard controls
    document.getElementById('expBtn').addEventListener('click', () => downloadCsv('overview'));
    document.getElementById('refBtn').addEventListener('click', async () => { await loadDashboard(); await refreshNotifications(); toast('Dashboard refreshed from database', 'ok'); });
    document.getElementById('mapRefBtn').addEventListener('click', async () => { await loadDashboard(); toast('Map markers synced', 'ok'); });
    document.getElementById('mapRoutesTog').addEventListener('click', e => {
      state.showRoutes = !state.showRoutes;
      const btn = e.currentTarget;
      btn.innerHTML = `<i class="fa-solid fa-route mr-1"></i>Routes: ${state.showRoutes ? 'ON' : 'OFF'}`;
      btn.className = state.showRoutes
        ? 'text-[10px] font-semibold px-2 py-0.5 rounded bg-blue-50 text-blue-700 hover:bg-blue-100 cursor-pointer ml-1'
        : 'text-[10px] font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-500 hover:bg-slate-200 cursor-pointer ml-1';
      if (state.overview) renderRoutePolylines(state.overview);
    });
    document.getElementById('nodeDir').addEventListener('click', () => navigateTo('bins'));
    document.getElementById('ppCountBadge').addEventListener('click', () => navigateTo('processing'));
    document.getElementById('dashAddRcBtn').addEventListener('click', () => openRcModal());
    document.getElementById('rcBody').addEventListener('click', e => { if (e.target.closest('.dash-rc-go')) navigateTo('recycling'); });

    // Dashboard alert filter & actions
    document.querySelectorAll('.af').forEach(btn => btn.addEventListener('click', () => {
      document.querySelectorAll('.af').forEach(x => { x.classList.remove('bg-slate-100', 'text-slate-600'); x.classList.add('text-slate-400'); });
      btn.classList.add('bg-slate-100', 'text-slate-600');
      btn.classList.remove('text-slate-400');
      state.alertFilter = btn.dataset.f;
      if (state.overview) renderDashboardAlerts(state.overview);
    }));
    document.getElementById('aList').addEventListener('click', async e => {
      const ack = e.target.closest('.dash-ack');
      const res = e.target.closest('.dash-res');
      if (ack) {
        await api(`/api/alerts/${ack.dataset.id}/acknowledge`, { method: 'POST' });
        toast('Alert acknowledged', 'ok');
        await loadDashboard();
      } else if (res) {
        await api(`/api/alerts/${res.dataset.id}/resolve`, { method: 'POST' });
        toast('Alert resolved', 'ok');
        await loadDashboard();
      }
    });
    document.getElementById('aClr').addEventListener('click', () => {
      if (!canMutate()) return;
      openConfirm('Resolve All Open Alerts', 'Mark all open and acknowledged alerts as resolved?', async () => {
        const res = await api('/api/alerts/resolve-all', { method: 'POST' });
        toast(`Resolved ${res.resolved_count || 0} alert(s)`, 'ok');
        await loadDashboard();
      }, 'Resolve All');
    });

    // Trend tabs
    document.querySelectorAll('.ct').forEach(tab => tab.addEventListener('click', () => {
      document.querySelectorAll('.ct').forEach(x => { x.classList.remove('ta', 'bg-white', 'shadow-sm', 'text-blue-700'); x.classList.add('ti', 'text-slate-400'); });
      tab.classList.add('ta', 'bg-white', 'shadow-sm', 'text-blue-700');
      tab.classList.remove('ti', 'text-slate-400');
      state.trendPeriod = tab.dataset.p;
      if (state.overview) renderTrendChart(state.overview);
    }));

    // Sector details modal
    document.getElementById('secBtn').addEventListener('click', () => {
      const sectors = state.overview?.sectors || [];
      document.getElementById('secBody').innerHTML = sectors.map(s => `
        <div class="flex items-center justify-between py-2.5 border-b bc border-slate-100 last:border-0">
          <div class="flex items-center gap-2.5">
            <div class="w-9 h-9 rounded-lg bg-slate-100 flex items-center justify-center font-bold text-[11px] tm text-slate-800">${s.score}%</div>
            <div><p class="text-[12px] font-semibold tm text-slate-800">${esc(s.zone)}</p><p class="text-[10px] ts text-slate-400">${s.bins} bins • Avg fill ${s.avg_fill}%</p></div>
          </div>
          <div class="text-right"><p class="text-[12px] font-bold tm text-slate-800">${s.collected_tons} T</p><p class="text-[10px] text-slate-400">collected</p></div>
        </div>
      `).join('') || '<p class="text-center text-slate-400 text-xs py-4">No sector data</p>';
      document.getElementById('secM').classList.add('on');
    });

    // Quick actions
    document.getElementById('qaAddBin').addEventListener('click', () => canMutate() ? openBinModal() : toast('Operator/Admin access required', 'warn'));
    document.getElementById('qaLogCol').addEventListener('click', () => canMutate() ? openCollectionModal() : toast('Operator/Admin access required', 'warn'));
    document.getElementById('qaAddRoute').addEventListener('click', () => canMutate() ? openRouteModal() : toast('Operator/Admin access required', 'warn'));
    document.getElementById('qaBroadcast').addEventListener('click', () => canMutate() ? openBroadcastModal() : toast('Operator/Admin access required', 'warn'));
    document.getElementById('qaEvalAlerts').addEventListener('click', async () => {
      if (!canMutate()) return toast('Operator/Admin access required', 'warn');
      try {
        const res = await api('/api/alerts/evaluate', { method: 'POST' });
        toast(`Evaluated rules: ${res.created?.length || 0} new alert(s)`, 'ok');
        await loadDashboard();
        await refreshNotifications();
      } catch (err) { toast(err.message, 'err'); }
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    bindStaticHandlers();
    checkSession();
  });
})();
