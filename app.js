(function () {
  const I18N = window.I18N;
  const Storage = window.StorageAPI;
  const Body3D = window.Body3D;

  const INJECTION_ZONES = [
    'abdomen_ul',
    'abdomen_ur',
    'abdomen_ll',
    'abdomen_lr',
    'thigh_l',
    'thigh_r',
    'arm_l',
    'arm_r',
    'glute_l',
    'glute_r'
  ];

  const MEASUREMENT_ZONES = [
    'neck',
    'arm_l',
    'arm_r',
    'chest',
    'belly',
    'waist',
    'hips',
    'thigh_l',
    'thigh_r'
  ];

  const ICS_DAYS = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];

  const DEFAULT_DEMO_A = {
    neck: 42,
    chest: 114,
    waist: 112,
    belly: 120,
    hips: 116,
    arm_l: 38,
    arm_r: 38,
    thigh_l: 66,
    thigh_r: 66
  };

  const DEFAULT_DEMO_B = {
    neck: 39,
    chest: 104,
    waist: 94,
    belly: 100,
    hips: 104,
    arm_l: 35,
    arm_r: 35,
    thigh_l: 60,
    thigh_r: 60
  };

  const state = {
    lang: I18N.detectLang(),
    tab: 'overview',
    bodySubtab: 'weight',
    weightRange: '90',
    selectedInjectionSite: 'abdomen_ul',
    selectedMeasureZone: 'belly',
    view3dMode: 'side-by-side',
    view3dAngle: 'threeQuarter',
    view3dShowRings: true,
    view3dZoom: 1.0,
    view3dSourceA: 'auto',
    view3dSourceB: 'auto',
    customModelA: { ...DEFAULT_DEMO_A },
    customModelB: { ...DEFAULT_DEMO_B },
    slidersTarget: 'A',
    editingGlucoseRange: false,
    locked: false,
    encryptionEnabled: false,
    persisted: false,
    persistSupported: false,
    lastBackupAt: null,
    preferences: {
      reminderDay: 1,
      reminderTime: '17:00',
      glucoseMin: 900,
      glucoseMax: 1100,
      heightCm: 175,
      browserNotifEnabled: false,
      lastNotifiedKey: ''
    },
    injections: [],
    weights: [],
    measurements: [],
    glucose: []
  };

  let toastTimer = null;
  let reminderTimer = null;
  let body3dViewer = null;
  let body3dHighResTimer = null;

  const $ = (sel, root = document) => root.querySelector(sel);
  const t = (key, params) => I18N.t(state.lang, key, params);

  function escapeHtml(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function showToast(msg) {
    const el = $('#toast');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add('hidden'), 2800);
  }

  function toLocalDateTimeInput(dateObj) {
    const d = dateObj || new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function toLocalDateInput(dateObj) {
    const d = dateObj || new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function parseDecimal(raw) {
    if (typeof raw !== 'string') return Number(raw);
    const cleaned = raw.trim().replace(',', '.');
    if (cleaned === '') return NaN;
    return Number(cleaned);
  }

  function formatNumber(val, decimals) {
    const num = Number(val);
    if (!Number.isFinite(num)) return '—';
    const opts = decimals !== undefined
      ? { minimumFractionDigits: 0, maximumFractionDigits: decimals }
      : { maximumFractionDigits: 2 };
    return num.toLocaleString(state.lang === 'fr' ? 'fr-FR' : 'en-GB', opts);
  }

  function formatDelta(val, unit, decimals = 1) {
    const num = Number(val);
    if (!Number.isFinite(num)) return '';
    const rounded = Number(num.toFixed(decimals));
    const sign = rounded > 0 ? '+' : '';
    const str = rounded.toLocaleString(state.lang === 'fr' ? 'fr-FR' : 'en-GB', {
      minimumFractionDigits: 0,
      maximumFractionDigits: decimals
    });
    return `${sign}${str} ${unit}`;
  }

  function daysBetween(a, b) {
    const msPerDay = 86400000;
    const utcA = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
    const utcB = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.round((utcB - utcA) / msPerDay);
  }

  function relativeDayLabel(iso) {
    if (!iso) return t('siteLastUsedNever');
    const d = new Date(iso);
    const diff = daysBetween(d, new Date());
    if (diff <= 0) return t('today');
    if (diff === 1) return t('yesterday');
    return t('daysAgo', { n: diff });
  }

  function getLastUsedDateByZone() {
    const map = {};
    for (const rec of state.injections) {
      if (rec.site && !map[rec.site]) {
        map[rec.site] = rec.timestamp;
      }
    }
    return map;
  }

  function getLastInjection() {
    return state.injections.length ? state.injections[0] : null;
  }

  function pickSuggestedSite() {
    const last = getLastInjection();
    if (!last) return 'abdomen_ul';
    const lastUsedMap = getLastUsedDateByZone();
    const unused = INJECTION_ZONES.find((z) => !lastUsedMap[z]);
    if (unused) return unused;
    // Suggest the least recently used site
    let oldestZone = INJECTION_ZONES[0];
    let oldestTime = Infinity;
    for (const z of INJECTION_ZONES) {
      const ts = new Date(lastUsedMap[z]).getTime();
      if (ts < oldestTime) {
        oldestTime = ts;
        oldestZone = z;
      }
    }
    return oldestZone;
  }

  function getScheduleParts() {
    const day = Number.isInteger(Number(state.preferences.reminderDay))
      ? Number(state.preferences.reminderDay)
      : 1;
    const timeStr = /^\d{2}:\d{2}$/.test(state.preferences.reminderTime || '')
      ? state.preferences.reminderTime
      : '17:00';
    const [hour, minute] = timeStr.split(':').map(Number);
    return { day, timeStr, hour, minute };
  }

  function getNextScheduledOccurrence(fromDate = new Date()) {
    const { day, hour, minute } = getScheduleParts();
    const candidate = new Date(fromDate);
    candidate.setSeconds(0, 0);
    candidate.setHours(hour, minute, 0, 0);
    let deltaDays = (day - candidate.getDay() + 7) % 7;
    if (deltaDays === 0 && candidate.getTime() <= fromDate.getTime()) {
      deltaDays = 7;
    }
    candidate.setDate(candidate.getDate() + deltaDays);
    return candidate;
  }

  function getCurrentCycleStart(fromDate = new Date()) {
    const { day, hour, minute } = getScheduleParts();
    const start = new Date(fromDate);
    start.setHours(0, 0, 0, 0);
    const backDays = (start.getDay() - day + 7) % 7;
    start.setDate(start.getDate() - backDays);
    // Count injections logged on or after the scheduled day's midnight
    // (or keep simple: same scheduled week window).
    return { start, scheduledTime: { hour, minute } };
  }

  function isInjectionDoneForCurrentWeek() {
    const last = getLastInjection();
    if (!last) return false;
    const { start } = getCurrentCycleStart(new Date());
    return new Date(last.timestamp).getTime() >= start.getTime();
  }

  function formatCountdown(targetDate) {
    const diffMs = Math.max(0, targetDate.getTime() - Date.now());
    const totalMin = Math.floor(diffMs / 60000);
    const days = Math.floor(totalMin / 1440);
    const hours = Math.floor((totalMin % 1440) / 60);
    const mins = totalMin % 60;
    const parts = [];
    if (days > 0) parts.push(t('daysShort', { n: days }));
    if (hours > 0 || days > 0) parts.push(t('hoursShort', { n: hours }));
    parts.push(t('minutesShort', { n: mins }));
    return parts.join(' ');
  }

  function downloadBlob(content, filename, mimeType) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 100);
  }

  function generateICS() {
    const { day, hour, minute } = getScheduleParts();
    const next = getNextScheduledOccurrence(new Date());
    const end = new Date(next.getTime() + 15 * 60000);
    const pad = (n) => String(n).padStart(2, '0');
    const fmtLocal = (d) =>
      `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}T${pad(d.getHours())}${pad(d.getMinutes())}00`;
    const nowUtc = new Date();
    const dtStamp = `${nowUtc.getUTCFullYear()}${pad(nowUtc.getUTCMonth() + 1)}${pad(nowUtc.getUTCDate())}T${pad(nowUtc.getUTCHours())}${pad(nowUtc.getUTCMinutes())}${pad(nowUtc.getUTCSeconds())}Z`;
    const byDay = ICS_DAYS[day] || 'MO';
    const summary = t('icsSummary').replace(/\r?\n/g, ' ');
    const description = t('icsDescription').replace(/\r?\n/g, '\\n');

    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//HealthTrack//LocalFirstPWA//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      'BEGIN:VEVENT',
      `UID:healthtrack-weekly-injection-${byDay}-${pad(hour)}${pad(minute)}@local`,
      `DTSTAMP:${dtStamp}`,
      `DTSTART:${fmtLocal(next)}`,
      `DTEND:${fmtLocal(end)}`,
      `RRULE:FREQ=WEEKLY;BYDAY=${byDay}`,
      `SUMMARY:${summary}`,
      `DESCRIPTION:${description}`,
      'BEGIN:VALARM',
      'TRIGGER:-PT15M',
      'ACTION:DISPLAY',
      `DESCRIPTION:${summary}`,
      'END:VALARM',
      'BEGIN:VALARM',
      'TRIGGER:PT0M',
      'ACTION:DISPLAY',
      `DESCRIPTION:${summary}`,
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ];
    return lines.join('\r\n') + '\r\n';
  }

  function downloadICS() {
    const ics = generateICS();
    const dayKey = ICS_DAYS[getScheduleParts().day] || 'MO';
    downloadBlob(ics, `healthtrack-injection-${dayKey.toLowerCase()}.ics`, 'text/calendar;charset=utf-8');
    showToast(t('calendarAddedToast'));
  }

  // Modal helper for passphrase prompt
  function askPassphrase({ title, desc, confirmLabel }) {
    return new Promise((resolve) => {
      const overlay = $('#passModal');
      const titleEl = $('#passModalTitle');
      const descEl = $('#passModalDesc');
      const inputEl = $('#passModalInput');
      const errEl = $('#passModalError');
      const form = $('#passModalForm');
      const cancelBtn = $('#passModalCancel');
      const confirmBtn = $('#passModalConfirm');

      titleEl.textContent = title;
      descEl.textContent = desc;
      inputEl.value = '';
      inputEl.placeholder = t('passphrasePlaceholder');
      errEl.classList.add('hidden');
      cancelBtn.textContent = t('cancel');
      confirmBtn.textContent = confirmLabel || t('save');
      overlay.classList.remove('hidden');
      setTimeout(() => inputEl.focus(), 50);

      const cleanup = () => {
        overlay.classList.add('hidden');
        form.removeEventListener('submit', onSubmit);
        cancelBtn.removeEventListener('click', onCancel);
      };

      const onSubmit = (e) => {
        e.preventDefault();
        const val = inputEl.value;
        if (!val) {
          errEl.textContent = t('requiredField');
          errEl.classList.remove('hidden');
          return;
        }
        cleanup();
        resolve(val);
      };

      const onCancel = () => {
        cleanup();
        resolve(null);
      };

      form.addEventListener('submit', onSubmit);
      cancelBtn.addEventListener('click', onCancel);
    });
  }

  // Header & Static i18n update
  function updateChrome() {
    document.documentElement.lang = state.lang;
    $('#headerTitle').textContent = t('appName');
    $('#headerSubtitle').textContent = t('appSubtitle');
    $('#langToggle').setAttribute('aria-label', t('langToggleAria'));

    document.querySelectorAll('[data-lang-opt]').forEach((el) => {
      el.classList.toggle('active', el.getAttribute('data-lang-opt') === state.lang);
    });

    document.querySelectorAll('[data-i18n]').forEach((el) => {
      el.textContent = t(el.getAttribute('data-i18n'));
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === state.tab);
    });

    const lockBtn = $('#lockBtn');
    lockBtn.classList.toggle('hidden', !state.encryptionEnabled || state.locked);
    lockBtn.setAttribute('aria-label', t('lockNow'));

    // Lock screen text
    $('#lockTitle').textContent = t('lockedTitle');
    $('#lockDesc').textContent = t('lockedDesc');
    $('#unlockInput').placeholder = t('passphrasePlaceholder');
    $('#unlockSubmit').textContent = t('unlockBtn');
  }

  async function refreshData() {
    const encMeta = await Storage.getEncryptionMeta();
    state.encryptionEnabled = Boolean(encMeta.enabled);

    const persistInfo = await Storage.checkPersistentStorage();
    state.persistSupported = persistInfo.supported;
    state.persisted = persistInfo.persisted;

    state.lastBackupAt = await Storage.getMeta('lastBackupAt');
    state.preferences = await Storage.getPreferences();

    if (state.encryptionEnabled && Storage.isLocked()) {
      state.locked = true;
      state.injections = [];
      state.weights = [];
      state.measurements = [];
      state.glucose = [];
      $('#lockScreen').classList.remove('hidden');
      updateChrome();
      return;
    }

    state.locked = false;
    $('#lockScreen').classList.add('hidden');
    state.injections = await Storage.getAll('injections');
    state.weights = await Storage.getAll('weights');
    state.measurements = await Storage.getAll('measurements');
    state.glucose = await Storage.getAll('glucose');
    state.selectedInjectionSite = pickSuggestedSite();
    updateChrome();
    render();
  }

  // Inline SVG Line Chart (handles 0, 1, or N points cleanly)
  function renderLineChartSVG(points, options) {
    if (!points || points.length === 0) {
      return `<div class="chart-empty">${escapeHtml(t('chartNeedMore'))}</div>`;
    }

    const opts = options || {};
    const W = 540;
    const H = 210;
    const padL = 48;
    const padR = 16;
    const padT = 18;
    const padB = 34;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;

    const vals = points.map((p) => Number(p.value));
    let minVal = Math.min(...vals);
    let maxVal = Math.max(...vals);

    if (opts.bandMin !== undefined && opts.bandMax !== undefined) {
      minVal = Math.min(minVal, opts.bandMin);
      maxVal = Math.max(maxVal, opts.bandMax);
    }

    if (minVal === maxVal) {
      const span = Math.max(1, Math.abs(minVal) * 0.05);
      minVal -= span;
      maxVal += span;
    } else {
      const pad = (maxVal - minVal) * 0.14;
      minVal -= pad;
      maxVal += pad;
    }

    const times = points.map((p) => new Date(p.timestamp).getTime());
    const minT = Math.min(...times);
    const maxT = Math.max(...times);

    const xOf = (tVal, idx) => {
      if (points.length === 1) return padL + innerW / 2;
      if (maxT === minT) return padL + (idx / (points.length - 1)) * innerW;
      return padL + ((tVal - minT) / (maxT - minT)) * innerW;
    };

    const yOf = (v) => padT + innerH - ((v - minVal) / (maxVal - minVal)) * innerH;

    // Horizontal grid ticks (4 lines)
    const gridLines = [];
    for (let i = 0; i <= 3; i += 1) {
      const v = minVal + ((maxVal - minVal) * i) / 3;
      const y = yOf(v);
      const label = Math.abs(v) >= 100 ? Math.round(v) : v.toFixed(1);
      gridLines.push(
        `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="#e2e8f0" stroke-width="1"/>` +
        `<text x="${padL - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-size="11" fill="#64748b">${label}</text>`
      );
    }

    let bandSvg = '';
    if (opts.bandMin !== undefined && opts.bandMax !== undefined) {
      const yTop = yOf(opts.bandMax);
      const yBot = yOf(opts.bandMin);
      const rectH = Math.max(0, yBot - yTop);
      bandSvg = `<rect x="${padL}" y="${yTop.toFixed(1)}" width="${innerW}" height="${rectH.toFixed(1)}" fill="#0f766e" fill-opacity="0.08"/>` +
        `<line x1="${padL}" y1="${yTop.toFixed(1)}" x2="${W - padR}" y2="${yTop.toFixed(1)}" stroke="#0f766e" stroke-opacity="0.35" stroke-dasharray="4 4"/>` +
        `<line x1="${padL}" y1="${yBot.toFixed(1)}" x2="${W - padR}" y2="${yBot.toFixed(1)}" stroke="#0f766e" stroke-opacity="0.35" stroke-dasharray="4 4"/>`;
    }

    const coords = points.map((p, idx) => ({
      x: xOf(times[idx], idx),
      y: yOf(Number(p.value)),
      label: I18N.formatShortDate(p.timestamp, state.lang),
      value: p.value
    }));

    let pathSvg = '';
    if (coords.length > 1) {
      const d = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
      const areaD = `${d} L ${coords[coords.length - 1].x.toFixed(1)} ${(padT + innerH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;
      pathSvg =
        `<path d="${areaD}" fill="#0f766e" fill-opacity="0.08"/>` +
        `<path d="${d}" fill="none" stroke="#0f766e" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round"/>`;
    }

    const dotsSvg = coords
      .map((c) => {
        const showSingleLabel = coords.length === 1;
        return `<g>
          <circle cx="${c.x.toFixed(1)}" cy="${c.y.toFixed(1)}" r="${showSingleLabel ? 6 : 4.2}" fill="#0f766e" stroke="#ffffff" stroke-width="2"/>
          ${showSingleLabel ? `<text x="${c.x.toFixed(1)}" y="${(c.y - 12).toFixed(1)}" text-anchor="middle" font-size="12" font-weight="700" fill="#0f172a">${escapeHtml(formatNumber(c.value, 1))} ${escapeHtml(opts.unit || '')}</text>` : ''}
        </g>`;
      })
      .join('');

    // X-axis date labels (first, middle if >=3, last)
    const xLabels = [];
    if (coords.length === 1) {
      xLabels.push(`<text x="${coords[0].x.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="11" fill="#64748b">${escapeHtml(coords[0].label)}</text>`);
    } else {
      xLabels.push(`<text x="${coords[0].x.toFixed(1)}" y="${H - 10}" text-anchor="start" font-size="11" fill="#64748b">${escapeHtml(coords[0].label)}</text>`);
      if (coords.length >= 3) {
        const mid = coords[Math.floor(coords.length / 2)];
        xLabels.push(`<text x="${mid.x.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="11" fill="#64748b">${escapeHtml(mid.label)}</text>`);
      }
      const last = coords[coords.length - 1];
      xLabels.push(`<text x="${last.x.toFixed(1)}" y="${H - 10}" text-anchor="end" font-size="11" fill="#64748b">${escapeHtml(last.label)}</text>`);
    }

    return `
      <div class="chart-wrap">
        <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="${escapeHtml(opts.ariaLabel || 'Chart')}">
          ${bandSvg}
          ${gridLines.join('')}
          ${pathSvg}
          ${dotsSvg}
          ${xLabels.join('')}
        </svg>
      </div>
    `;
  }

  // Interactive Body Map SVG (Front & Back silhouettes)
  function renderBodyMap(selectedSite, lastSite) {
    const zoneClass = (zone) => {
      const cls = ['body-hotspot'];
      if (zone === selectedSite) cls.push('selected');
      else if (zone === lastSite) cls.push('last-used');
      return cls.join(' ');
    };

    const hotspot = (zone, cx, cy, shortCode) => `
      <g class="${zoneClass(zone)}" data-zone="${zone}" role="button" tabindex="0" aria-label="${escapeHtml(t('zone_' + zone))}">
        <circle class="zone-ring" cx="${cx}" cy="${cy}" r="14"></circle>
        <circle class="zone-dot" cx="${cx}" cy="${cy}" r="9"></circle>
        <text x="${cx}" y="${cy}">${shortCode}</text>
      </g>
    `;

    const silhouette = `
      <circle class="body-silhouette" cx="80" cy="28" r="18"></circle>
      <path class="body-silhouette" d="M68 46 H92 L114 58 L130 128 L116 132 L103 82 L104 148 L112 246 L90 248 L82 170 H78 L70 248 L48 246 L56 148 L57 82 L44 132 L30 128 L46 58 Z"></path>
    `;

    return `
      <div class="body-map-grid">
        <div class="body-figure-wrap">
          <div class="body-figure-label">${escapeHtml(t('bodyMapFront'))}</div>
          <svg viewBox="0 0 160 264" class="body-svg">
            ${silhouette}
            ${hotspot('arm_r', 41, 102, 'AR')}
            ${hotspot('arm_l', 119, 102, 'AL')}
            ${hotspot('abdomen_ur', 68, 106, 'UR')}
            ${hotspot('abdomen_ul', 92, 106, 'UL')}
            ${hotspot('abdomen_lr', 68, 134, 'LR')}
            ${hotspot('abdomen_ll', 92, 134, 'LL')}
            ${hotspot('thigh_r', 64, 186, 'TR')}
            ${hotspot('thigh_l', 96, 186, 'TL')}
          </svg>
        </div>
        <div class="body-figure-wrap">
          <div class="body-figure-label">${escapeHtml(t('bodyMapBack'))}</div>
          <svg viewBox="0 0 160 264" class="body-svg">
            ${silhouette}
            ${hotspot('arm_l', 41, 102, 'AL')}
            ${hotspot('arm_r', 119, 102, 'AR')}
            ${hotspot('glute_l', 67, 148, 'GL')}
            ${hotspot('glute_r', 93, 148, 'GR')}
            ${hotspot('thigh_l', 65, 190, 'TL')}
            ${hotspot('thigh_r', 95, 190, 'TR')}
          </svg>
        </div>
      </div>
      <div class="legend">
        <span class="legend-item"><span class="swatch swatch-selected"></span>${escapeHtml(t('legendSelected'))}</span>
        <span class="legend-item"><span class="swatch swatch-last"></span>${escapeHtml(t('legendLastUsed'))}</span>
        <span class="legend-item"><span class="swatch"></span>${escapeHtml(t('legendAvailable'))}</span>
      </div>
    `;
  }

  // ===== TAB RENDERERS =====

  function renderOverview() {
    const lastInj = getLastInjection();
    const doneWeek = isInjectionDoneForCurrentWeek();
    const nextSched = getNextScheduledOccurrence(new Date());
    const { day, timeStr } = getScheduleParts();
    const dayName = t('day_' + day);

    const totalEntries = state.injections.length + state.weights.length + state.measurements.length + state.glucose.length;
    let backupBanner = '';
    if (totalEntries > 0) {
      if (!state.lastBackupAt) {
        backupBanner = `
          <div class="card card-amber stack-sm">
            <div class="row-between">
              <strong style="color: var(--amber-text);">${escapeHtml(t('backupBannerTitle'))}</strong>
              <button type="button" class="btn btn-amber btn-sm" data-goto="security">${escapeHtml(t('backupNowBtn'))}</button>
            </div>
            <p class="muted" style="color: var(--amber-text);">${escapeHtml(t('backupBannerNever'))}</p>
          </div>
        `;
      } else {
        const ageDays = daysBetween(new Date(state.lastBackupAt), new Date());
        if (ageDays >= 14) {
          backupBanner = `
            <div class="card card-amber stack-sm">
              <div class="row-between">
                <strong style="color: var(--amber-text);">${escapeHtml(t('backupBannerTitle'))}</strong>
                <button type="button" class="btn btn-amber btn-sm" data-goto="security">${escapeHtml(t('backupNowBtn'))}</button>
              </div>
              <p class="muted" style="color: var(--amber-text);">${escapeHtml(t('backupBannerOld', { n: ageDays }))}</p>
            </div>
          `;
        }
      }
    }

    // Glucose today
    const todayStr = toLocalDateInput(new Date());
    const todayGluc = state.glucose.find((g) => toLocalDateInput(new Date(g.timestamp)) === todayStr);
    const latestGluc = state.glucose[0] || null;

    // Weight snapshot
    const latestWeight = state.weights[0] || null;
    const prevWeight = state.weights[1] || null;
    const weightDelta = latestWeight && prevWeight
      ? formatDelta(latestWeight.value - prevWeight.value, 'kg', 1)
      : '';

    // Measurements snapshot
    const trackedZones = new Set();
    for (const m of state.measurements) {
      Object.entries(m.values || {}).forEach(([k, v]) => {
        if (v !== '' && v !== null && v !== undefined) trackedZones.add(k);
      });
    }
    const latestMeas = state.measurements[0] || null;
    const latestMeasChips = latestMeas
      ? Object.entries(latestMeas.values || {})
          .filter(([, v]) => v !== '' && v !== null && v !== undefined)
          .slice(0, 4)
          .map(([k, v]) => `<span class="chip">${escapeHtml(t('mzone_' + k))}: <strong>${escapeHtml(formatNumber(v, 1))} cm</strong></span>`)
          .join('')
      : '';

    return `
      <h2 class="section-title">${escapeHtml(t('overviewGreeting'))}</h2>
      ${backupBanner}

      <div class="card ${doneWeek ? 'card-teal' : ''}">
        <div class="card-header">
          <h3 class="card-title">${escapeHtml(t('injectionCardTitle'))}</h3>
          <span class="badge ${doneWeek ? 'badge-success' : 'badge-amber'}">
            ${doneWeek ? escapeHtml(t('injectionDoneWeek')) : escapeHtml(t('injectionInPrefix', { time: formatCountdown(nextSched) }))}
          </span>
        </div>
        <p class="muted">${escapeHtml(t('reminderScheduleDesc', { day: dayName, time: timeStr }))}</p>
        <p class="muted" style="margin-top: 4px;">
          ${lastInj
            ? escapeHtml(t('injectionLastSite', { site: t('zone_' + lastInj.site) })) + ' · ' + escapeHtml(relativeDayLabel(lastInj.timestamp))
            : escapeHtml(t('injectionNoHistory'))}
        </p>
        <div class="row-gap wrap" style="margin-top: 12px;">
          <button type="button" class="btn btn-primary btn-sm" data-goto="injections">${escapeHtml(t('quickLog'))}</button>
          <button type="button" class="btn btn-secondary btn-sm" id="overviewIcsBtn">${escapeHtml(t('addCalendarBtn'))}</button>
        </div>
      </div>

      <div class="summary-grid">
        <div class="card stack-sm">
          <div class="row-between">
            <span class="stat-label">${escapeHtml(t('glucoseCardTitle'))}</span>
            <button type="button" class="pill-btn active" data-goto="glucose">${escapeHtml(t('quickLog'))}</button>
          </div>
          <div class="overview-kpi">${todayGluc ? `${escapeHtml(formatNumber(todayGluc.value, 0))} <span style="font-size:0.85rem;font-weight:600;color:var(--text-soft)">mg/L</span>` : '—'}</div>
          <p class="hint" style="margin:0;">
            ${todayGluc
              ? escapeHtml(I18N.formatDateTime(todayGluc.timestamp, state.lang))
              : (latestGluc ? `${escapeHtml(t('latest'))}: ${escapeHtml(formatNumber(latestGluc.value, 0))} mg/L` : escapeHtml(t('glucoseNoToday')))}
          </p>
        </div>

        <div class="card stack-sm">
          <div class="row-between">
            <span class="stat-label">${escapeHtml(t('weightCardTitle'))}</span>
            <button type="button" class="pill-btn active" data-goto="body-weight">${escapeHtml(t('quickLog'))}</button>
          </div>
          <div class="overview-kpi">${latestWeight ? `${escapeHtml(formatNumber(latestWeight.value, 1))} <span style="font-size:0.85rem;font-weight:600;color:var(--text-soft)">kg</span>` : '—'}</div>
          <p class="hint" style="margin:0;">
            ${weightDelta ? escapeHtml(weightDelta) : (latestWeight ? escapeHtml(I18N.formatShortDate(latestWeight.timestamp, state.lang)) : escapeHtml(t('noDataYet')))}
          </p>
        </div>
      </div>

      <div class="card stack-sm">
        <div class="row-between">
          <h3 class="card-title">${escapeHtml(t('measurementsCardTitle'))}</h3>
          <button type="button" class="btn btn-secondary btn-sm" data-goto="body-measurements">${escapeHtml(t('viewAll'))}</button>
        </div>
        ${latestMeas
          ? `<p class="hint" style="margin:0;">${escapeHtml(t('measurementsCount', { n: trackedZones.size }))} · ${escapeHtml(I18N.formatDate(latestMeas.timestamp, state.lang))}</p>
             <div class="history-chips">${latestMeasChips}</div>`
          : `<p class="muted">${escapeHtml(t('measurementsNone'))}</p>`}
      </div>

      <div class="card stack-sm">
        <h3 class="card-title">${escapeHtml(t('installTipTitle'))}</h3>
        <p class="muted">• ${escapeHtml(t('installTipAndroid'))}</p>
        <p class="muted">• ${escapeHtml(t('installTipIos'))}</p>
      </div>
    `;
  }

  function renderInjections() {
    const lastInj = getLastInjection();
    const lastSite = lastInj ? lastInj.site : null;
    const lastUsedMap = getLastUsedDateByZone();
    const { day, timeStr } = getScheduleParts();
    const dayName = t('day_' + day);
    const notifOn = Boolean(state.preferences.browserNotifEnabled);

    const optionsHtml = INJECTION_ZONES.map((z) => {
      const when = lastUsedMap[z] ? ` — ${t('siteLastUsedAgo', { when: relativeDayLabel(lastUsedMap[z]) })}` : ` — ${t('siteLastUsedNever')}`;
      return `<option value="${z}" ${z === state.selectedInjectionSite ? 'selected' : ''}>${escapeHtml(t('zone_' + z) + when)}</option>`;
    }).join('');

    const historyHtml = state.injections.length
      ? state.injections.map((rec) => `
          <div class="history-item">
            <div class="history-main">
              <div class="history-value">${escapeHtml(t('zone_' + rec.site))}</div>
              <div class="history-meta">${escapeHtml(I18N.formatDateTime(rec.timestamp, state.lang))}${rec.dose ? ` · ${escapeHtml(rec.dose)}` : ''}</div>
              ${rec.notes ? `<div class="history-notes">${escapeHtml(rec.notes)}</div>` : ''}
            </div>
            <button type="button" class="btn btn-ghost-danger" data-del-store="injections" data-del-id="${escapeHtml(rec.id)}">${escapeHtml(t('delete'))}</button>
          </div>
        `).join('')
      : `<p class="muted">${escapeHtml(t('noDataYet'))}</p>`;

    return `
      <h2 class="section-title">${escapeHtml(t('injectionsTitle'))}</h2>

      <div class="card card-teal stack">
        <div class="row-between wrap">
          <div>
            <h3 class="card-title">${escapeHtml(t('reminderCardTitle'))}</h3>
            <p class="muted">${escapeHtml(t('reminderScheduleDesc', { day: dayName, time: timeStr }))}</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" id="downloadIcsBtn">${escapeHtml(t('addCalendarBtn'))}</button>
        </div>
        <div class="toggle-row" style="border-top: 1px solid #99f6e4; padding-top: 10px;">
          <label for="browserNotifToggle" style="font-size: 0.84rem; font-weight: 600; color: var(--text);">${escapeHtml(t('browserNotifLabel'))}</label>
          <input id="browserNotifToggle" type="checkbox" class="toggle-checkbox" ${notifOn ? 'checked' : ''}>
        </div>
        <p class="hint" style="margin-top: -6px;">${escapeHtml(t('browserNotifHint'))}</p>
      </div>

      <div class="card stack">
        <div class="row-between wrap">
          <h3 class="card-title">${escapeHtml(t('bodyMapTitle'))}</h3>
          <span class="badge badge-teal" id="selectedSiteBadge">${escapeHtml(t('zone_' + state.selectedInjectionSite))}</span>
        </div>
        ${renderBodyMap(state.selectedInjectionSite, lastSite)}

        <form id="injectionForm" class="stack" style="margin-top: 6px;">
          <div class="field">
            <label for="injSiteSelect">${escapeHtml(t('siteDropdownLabel'))}</label>
            <select id="injSiteSelect" class="select">${optionsHtml}</select>
          </div>
          <div class="field">
            <label for="injDateTime">${escapeHtml(t('dateTimeLabel'))}</label>
            <input id="injDateTime" type="datetime-local" class="input" value="${escapeHtml(toLocalDateTimeInput(new Date()))}" required>
          </div>
          <div class="field">
            <label for="injDose">${escapeHtml(t('doseLabel'))}</label>
            <input id="injDose" type="text" class="input" placeholder="${escapeHtml(t('dosePlaceholder'))}">
          </div>
          <div class="field">
            <label for="injNotes">${escapeHtml(t('notesLabel'))}</label>
            <textarea id="injNotes" class="textarea" placeholder="${escapeHtml(t('notesPlaceholder'))}"></textarea>
          </div>
          <button type="submit" class="btn btn-primary btn-full">${escapeHtml(t('saveInjectionBtn'))}</button>
        </form>
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('injectionHistoryTitle'))}</h3>
        <div class="history-list">${historyHtml}</div>
      </div>
    `;
  }

  function renderWeightSection() {
    const sortedAsc = [...state.weights].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    const latest = state.weights[0] || null;
    const prev = state.weights[1] || null;
    const first = sortedAsc[0] || null;

    const deltaPrev = latest && prev ? formatDelta(latest.value - prev.value, 'kg', 1) : '—';
    const deltaTotal = latest && first && sortedAsc.length > 1 ? formatDelta(latest.value - first.value, 'kg', 1) : '—';

    let chartPoints = sortedAsc;
    if (state.weightRange !== 'all') {
      const days = Number(state.weightRange);
      const cutoff = Date.now() - days * 86400000;
      const filtered = sortedAsc.filter((p) => new Date(p.timestamp).getTime() >= cutoff);
      if (filtered.length > 0) chartPoints = filtered;
    }

    const historyHtml = state.weights.length
      ? state.weights.map((rec) => `
          <div class="history-item">
            <div class="history-main">
              <div class="history-value">${escapeHtml(formatNumber(rec.value, 1))} kg</div>
              <div class="history-meta">${escapeHtml(I18N.formatDate(rec.timestamp, state.lang))}</div>
              ${rec.notes ? `<div class="history-notes">${escapeHtml(rec.notes)}</div>` : ''}
            </div>
            <button type="button" class="btn btn-ghost-danger" data-del-store="weights" data-del-id="${escapeHtml(rec.id)}">${escapeHtml(t('delete'))}</button>
          </div>
        `).join('')
      : `<p class="muted">${escapeHtml(t('noDataYet'))}</p>`;

    return `
      <div class="summary-grid-3">
        <div class="stat-box">
          <div class="stat-label">${escapeHtml(t('latest'))}</div>
          <div class="stat-value">${latest ? escapeHtml(formatNumber(latest.value, 1)) : '—'}</div>
          <div class="stat-sub">kg</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">${escapeHtml(t('change'))}</div>
          <div class="stat-value" style="font-size:1rem;">${escapeHtml(deltaPrev)}</div>
          <div class="stat-sub">${escapeHtml(t('previous'))}</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">${escapeHtml(t('totalChange'))}</div>
          <div class="stat-value" style="font-size:1rem;">${escapeHtml(deltaTotal)}</div>
          <div class="stat-sub">${escapeHtml(t('rangeAll'))}</div>
        </div>
      </div>

      <div class="card stack">
        <div class="row-between wrap">
          <h3 class="card-title">${escapeHtml(t('weightChartTitle'))}</h3>
          <div class="pill-group">
            <button type="button" class="pill-btn ${state.weightRange === '30' ? 'active' : ''}" data-wrange="30">${escapeHtml(t('range30'))}</button>
            <button type="button" class="pill-btn ${state.weightRange === '90' ? 'active' : ''}" data-wrange="90">${escapeHtml(t('range90'))}</button>
            <button type="button" class="pill-btn ${state.weightRange === 'all' ? 'active' : ''}" data-wrange="all">${escapeHtml(t('rangeAll'))}</button>
          </div>
        </div>
        ${renderLineChartSVG(chartPoints, { unit: 'kg', ariaLabel: t('weightChartTitle') })}
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('weightTitle'))}</h3>
        <form id="weightForm" class="stack">
          <div class="summary-grid">
            <div class="field">
              <label for="weightValue">${escapeHtml(t('weightInputLabel'))}</label>
              <input id="weightValue" type="text" inputmode="decimal" class="input" placeholder="${escapeHtml(t('weightPlaceholder'))}" required>
            </div>
            <div class="field">
              <label for="weightDate">${escapeHtml(t('dateLabel'))}</label>
              <input id="weightDate" type="date" class="input" value="${escapeHtml(toLocalDateInput(new Date()))}" required>
            </div>
          </div>
          <div class="field">
            <label for="weightNotes">${escapeHtml(t('notesLabel'))}</label>
            <input id="weightNotes" type="text" class="input" placeholder="${escapeHtml(t('notesPlaceholder'))}">
          </div>
          <button type="submit" class="btn btn-primary btn-full">${escapeHtml(t('saveWeightBtn'))}</button>
        </form>
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('weightHistoryTitle'))}</h3>
        <div class="history-list">${historyHtml}</div>
      </div>
    `;
  }

  function getMeasurementStatsByZone(zone) {
    const entries = [];
    for (const rec of state.measurements) {
      const val = rec.values ? rec.values[zone] : undefined;
      if (val !== undefined && val !== null && val !== '' && Number.isFinite(Number(val))) {
        entries.push({ timestamp: rec.timestamp, value: Number(val) });
      }
    }
    return entries; // newest first
  }

  function renderMeasurementsSection() {
    const zoneStatsHtml = MEASUREMENT_ZONES.map((z) => {
      const list = getMeasurementStatsByZone(z);
      const latest = list[0];
      const prev = list[1];
      const delta = latest && prev ? formatDelta(latest.value - prev.value, 'cm', 1) : '';
      return `
        <div class="stat-box">
          <div class="stat-label">${escapeHtml(t('mzone_' + z))}</div>
          <div class="stat-value" style="font-size:1.05rem;">${latest ? `${escapeHtml(formatNumber(latest.value, 1))} cm` : '—'}</div>
          ${delta ? `<div class="stat-sub">${escapeHtml(delta)}</div>` : ''}
        </div>
      `;
    }).join('');

    const zoneOptions = MEASUREMENT_ZONES.map((z) =>
      `<option value="${z}" ${z === state.selectedMeasureZone ? 'selected' : ''}>${escapeHtml(t('mzone_' + z))}</option>`
    ).join('');

    const chartPoints = [...getMeasurementStatsByZone(state.selectedMeasureZone)].reverse();

    const inputsHtml = MEASUREMENT_ZONES.map((z) => `
      <div class="field">
        <label for="mzone_${z}">${escapeHtml(t('mzone_' + z))} (cm)</label>
        <input id="mzone_${z}" data-mzone="${z}" type="text" inputmode="decimal" class="input" placeholder="cm">
      </div>
    `).join('');

    const historyHtml = state.measurements.length
      ? state.measurements.map((rec) => {
          const chips = Object.entries(rec.values || {})
            .filter(([, v]) => v !== '' && v !== null && v !== undefined)
            .map(([k, v]) => `<span class="chip">${escapeHtml(t('mzone_' + k))}: <strong>${escapeHtml(formatNumber(v, 1))} cm</strong></span>`)
            .join('');
          return `
            <div class="history-item">
              <div class="history-main">
                <div class="history-value">${escapeHtml(I18N.formatDate(rec.timestamp, state.lang))}</div>
                <div class="history-chips">${chips}</div>
                ${rec.notes ? `<div class="history-notes">${escapeHtml(rec.notes)}</div>` : ''}
              </div>
              <button type="button" class="btn btn-ghost-danger" data-del-store="measurements" data-del-id="${escapeHtml(rec.id)}">${escapeHtml(t('delete'))}</button>
            </div>
          `;
        }).join('')
      : `<p class="muted">${escapeHtml(t('noDataYet'))}</p>`;

    return `
      <div class="card stack">
        <div class="row-between wrap">
          <h3 class="card-title">${escapeHtml(t('measurementsSummaryTitle'))}</h3>
          <button type="button" class="btn btn-primary btn-sm" data-goto="body-3d">${escapeHtml(t('viewIn3dBtn'))}</button>
        </div>
        <div class="summary-grid">${zoneStatsHtml}</div>
      </div>

      <div class="card stack">
        <div class="row-between wrap">
          <h3 class="card-title">${escapeHtml(t('measurementsChartTitle'))}</h3>
          <select id="measureChartZone" class="select" style="width: auto; min-width: 150px;" aria-label="${escapeHtml(t('selectZoneChart'))}">
            ${zoneOptions}
          </select>
        </div>
        ${renderLineChartSVG(chartPoints, { unit: 'cm', ariaLabel: t('mzone_' + state.selectedMeasureZone) })}
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('measurementsTitle'))}</h3>
        <p class="muted">${escapeHtml(t('measurementsHint'))}</p>
        <form id="measurementsForm" class="stack">
          <div class="field">
            <label for="measDate">${escapeHtml(t('dateLabel'))}</label>
            <input id="measDate" type="date" class="input" value="${escapeHtml(toLocalDateInput(new Date()))}" required>
          </div>
          <div class="measurement-inputs-grid">${inputsHtml}</div>
          <div class="field">
            <label for="measNotes">${escapeHtml(t('notesLabel'))}</label>
            <input id="measNotes" type="text" class="input" placeholder="${escapeHtml(t('notesPlaceholder'))}">
          </div>
          <button type="submit" class="btn btn-primary btn-full">${escapeHtml(t('saveMeasurementsBtn'))}</button>
        </form>
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('measurementsHistoryTitle'))}</h3>
        <div class="history-list">${historyHtml}</div>
      </div>
    `;
  }

  function destroyBody3DViewer() {
    if (body3dHighResTimer) {
      clearTimeout(body3dHighResTimer);
      body3dHighResTimer = null;
    }
    if (body3dViewer) {
      body3dViewer.destroy();
      body3dViewer = null;
    }
  }

  // Chronological snapshots where each entry backfills omitted zones from earlier entries
  function getCumulativeMeasurementSnapshots() {
    const asc = [...state.measurements].sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));
    const running = {};
    const out = [];
    for (const rec of asc) {
      const vals = rec.values || {};
      for (const z of MEASUREMENT_ZONES) {
        const v = vals[z];
        if (v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v))) {
          running[z] = Number(v);
        }
      }
      out.push({
        id: rec.id,
        timestamp: rec.timestamp,
        values: { ...running }
      });
    }
    return out; // oldest first
  }

  function resolve3DModel(sourceKey, slot, snapshots) {
    const heightCm = Number(state.preferences.heightCm) || 175;
    if (sourceKey === 'demo_a') {
      return {
        label: t('previewDemoA'),
        values: Body3D.normalizeMeasurements({ ...DEFAULT_DEMO_A, heightCm })
      };
    }
    if (sourceKey === 'demo_b') {
      return {
        label: t('previewDemoB'),
        values: Body3D.normalizeMeasurements({ ...DEFAULT_DEMO_B, heightCm })
      };
    }
    if (sourceKey === 'custom') {
      const custom = slot === 'A' ? state.customModelA : state.customModelB;
      return {
        label: t('customPreviewOption'),
        values: Body3D.normalizeMeasurements({ ...custom, heightCm })
      };
    }
    const found = snapshots.find((s) => s.id === sourceKey);
    if (found) {
      return {
        label: I18N.formatDate(found.timestamp, state.lang),
        values: Body3D.normalizeMeasurements({ ...found.values, heightCm })
      };
    }
    // Fallback
    const fallback = slot === 'A' ? DEFAULT_DEMO_A : DEFAULT_DEMO_B;
    return {
      label: slot === 'A' ? t('previewDemoA') : t('previewDemoB'),
      values: Body3D.normalizeMeasurements({ ...fallback, heightCm })
    };
  }

  function getResolved3DSources() {
    const snapshots = getCumulativeMeasurementSnapshots();
    let srcA = state.view3dSourceA;
    let srcB = state.view3dSourceB;

    const validId = (k) => k === 'demo_a' || k === 'demo_b' || k === 'custom' || snapshots.some((s) => s.id === k);
    if (srcA === 'auto' || !validId(srcA)) {
      srcA = snapshots.length >= 2 ? snapshots[0].id : 'demo_a';
    }
    if (srcB === 'auto' || !validId(srcB)) {
      srcB = snapshots.length >= 1 ? snapshots[snapshots.length - 1].id : 'demo_b';
    }

    return {
      snapshots,
      srcA,
      srcB,
      modelA: resolve3DModel(srcA, 'A', snapshots),
      modelB: resolve3DModel(srcB, 'B', snapshots)
    };
  }

  function build3DSourceOptions(snapshots, selectedKey) {
    const items = [];
    for (let i = snapshots.length - 1; i >= 0; i -= 1) {
      const s = snapshots[i];
      const bellyTxt = Number.isFinite(s.values.belly) ? ` · ${formatNumber(s.values.belly, 0)} cm` : '';
      items.push(`<option value="${escapeHtml(s.id)}" ${selectedKey === s.id ? 'selected' : ''}>${escapeHtml(I18N.formatDate(s.timestamp, state.lang) + bellyTxt)}</option>`);
    }
    items.push(`<option value="demo_a" ${selectedKey === 'demo_a' ? 'selected' : ''}>${escapeHtml(t('previewDemoA'))}</option>`);
    items.push(`<option value="demo_b" ${selectedKey === 'demo_b' ? 'selected' : ''}>${escapeHtml(t('previewDemoB'))}</option>`);
    items.push(`<option value="custom" ${selectedKey === 'custom' ? 'selected' : ''}>${escapeHtml(t('customPreviewOption'))}</option>`);
    return items.join('');
  }

  function renderCompareTableRows(modelA, modelB) {
    const statsA = Body3D.measureRingStats(modelA.values);
    const statsB = Body3D.measureRingStats(modelB.values);
    const depthDiff = statsB.bellyDepthCm - statsA.bellyDepthCm;

    const rows = MEASUREMENT_ZONES.map((z) => {
      const aVal = Number(modelA.values[z]);
      const bVal = Number(modelB.values[z]);
      const diff = bVal - aVal;
      const cls = diff < -0.05 ? 'delta-good' : (diff > 0.05 ? 'delta-up' : '');
      const diffStr = Math.abs(diff) < 0.05 ? '0 cm' : formatDelta(diff, 'cm', 1);
      return `
        <tr>
          <td>${escapeHtml(t('mzone_' + z))}</td>
          <td class="num">${escapeHtml(formatNumber(aVal, 1))}</td>
          <td class="num">${escapeHtml(formatNumber(bVal, 1))}</td>
          <td class="num ${cls}">${escapeHtml(diffStr)}</td>
        </tr>
      `;
    }).join('');

    const depthSign = depthDiff > 0 ? '+' : '';
    const depthStr = `${depthSign}${formatNumber(depthDiff, 1)}`;
    return `
      <table class="compare-table">
        <thead>
          <tr>
            <th>${escapeHtml(t('zoneCol'))}</th>
            <th class="num">${escapeHtml(t('beforeCol'))}</th>
            <th class="num">${escapeHtml(t('afterCol'))}</th>
            <th class="num">${escapeHtml(t('diffCol'))}</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
      <p class="hint" style="margin-top:6px;">${escapeHtml(t('bellyProtrusionNote', { diff: depthStr }))}</p>
    `;
  }

  function renderBody3DSection() {
    const { snapshots, srcA, srcB, modelA, modelB } = getResolved3DSources();
    const heightCm = Number(state.preferences.heightCm) || 175;
    const isEditingA = state.slidersTarget === 'A';
    const activeSliderValues = isEditingA ? modelA.values : modelB.values;

    const sliderSpecs = [
      { key: 'belly', min: 65, max: 165, step: 0.5 },
      { key: 'waist', min: 60, max: 155, step: 0.5 },
      { key: 'chest', min: 75, max: 155, step: 0.5 },
      { key: 'hips', min: 75, max: 160, step: 0.5 },
      { key: 'neck', min: 30, max: 58, step: 0.5 },
      { key: 'arm_l', min: 22, max: 58, step: 0.5 },
      { key: 'arm_r', min: 22, max: 58, step: 0.5 },
      { key: 'thigh_l', min: 38, max: 92, step: 0.5 },
      { key: 'thigh_r', min: 38, max: 92, step: 0.5 }
    ];

    const slidersHtml = sliderSpecs.map((spec) => {
      const val = Number(activeSliderValues[spec.key]).toFixed(1);
      return `
        <div class="slider-item">
          <div class="slider-head">
            <span>${escapeHtml(t('mzone_' + spec.key))}</span>
            <strong id="sval_${spec.key}">${escapeHtml(formatNumber(val, 1))} cm</strong>
          </div>
          <input type="range" class="range-input" data-slider-zone="${spec.key}" min="${spec.min}" max="${spec.max}" step="${spec.step}" value="${val}">
        </div>
      `;
    }).join('');

    const badgeA = state.view3dMode !== 'single'
      ? `<div class="v3d-badge v3d-badge-a">
          <span id="v3dBadgeALabel">${escapeHtml(modelA.label)}</span>
          <strong id="v3dBadgeABelly">${escapeHtml(t('mzone_belly'))}: ${escapeHtml(formatNumber(modelA.values.belly, 0))} cm</strong>
        </div>`
      : '';
    const badgeB = `<div class="v3d-badge v3d-badge-b">
        <span id="v3dBadgeBLabel">${escapeHtml(modelB.label)}</span>
        <strong id="v3dBadgeBBelly">${escapeHtml(t('mzone_belly'))}: ${escapeHtml(formatNumber(modelB.values.belly, 0))} cm</strong>
      </div>`;

    return `
      <div class="card stack">
        <div class="row-between wrap">
          <div>
            <h3 class="card-title">${escapeHtml(t('body3dTitle'))}</h3>
            <p class="hint" style="margin-top:2px;">${escapeHtml(t('body3dSubtitle'))}</p>
          </div>
          <div class="field" style="width: 108px;">
            <label for="body3dHeight">${escapeHtml(t('heightLabel'))}</label>
            <input id="body3dHeight" type="number" min="120" max="230" class="input" style="min-height:36px;padding:4px 8px;" value="${escapeHtml(heightCm)}">
          </div>
        </div>

        <div class="segmented segmented-3" role="tablist">
          <button type="button" class="seg-btn ${state.view3dMode === 'side-by-side' ? 'active' : ''}" data-v3d-mode="side-by-side">${escapeHtml(t('modeSideBySide'))}</button>
          <button type="button" class="seg-btn ${state.view3dMode === 'overlay' ? 'active' : ''}" data-v3d-mode="overlay">${escapeHtml(t('modeOverlay'))}</button>
          <button type="button" class="seg-btn ${state.view3dMode === 'single' ? 'active' : ''}" data-v3d-mode="single">${escapeHtml(t('modeSingle'))}</button>
        </div>

        <div class="viewer3d-stage">
          <canvas id="body3dCanvas" class="viewer3d-canvas"></canvas>
          ${state.view3dMode === 'side-by-side' ? '<div class="viewer3d-divider"></div>' : ''}
          <div class="viewer3d-badges">${badgeA}${badgeB}</div>
          <div class="viewer3d-hint">${escapeHtml(t('dragToRotateHint'))}</div>
        </div>
        <p id="webglFallbackMsg" class="hint hidden">${escapeHtml(t('webglFallbackNote'))}</p>

        <div class="angle-bar">
          <div class="pill-group">
            <button type="button" class="pill-btn ${state.view3dAngle === 'front' ? 'active' : ''}" data-v3d-angle="front">${escapeHtml(t('angleFront'))}</button>
            <button type="button" class="pill-btn ${state.view3dAngle === 'threeQuarter' ? 'active' : ''}" data-v3d-angle="threeQuarter">${escapeHtml(t('angleThreeQuarter'))}</button>
            <button type="button" class="pill-btn ${state.view3dAngle === 'side' ? 'active' : ''}" data-v3d-angle="side">${escapeHtml(t('angleSide'))}</button>
            <button type="button" class="pill-btn ${state.view3dAngle === 'back' ? 'active' : ''}" data-v3d-angle="back">${escapeHtml(t('angleBack'))}</button>
          </div>
          <div class="row-gap">
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:0.76rem;font-weight:600;color:var(--text-muted);cursor:pointer;">
              <input id="v3dRingsToggle" type="checkbox" ${state.view3dShowRings ? 'checked' : ''} style="accent-color:var(--primary);width:16px;height:16px;">
              ${escapeHtml(t('showRingsLabel'))}
            </label>
            <div class="zoom-group">
              <button type="button" class="zoom-btn" id="v3dZoomOut" aria-label="Zoom out">−</button>
              <button type="button" class="zoom-btn" id="v3dZoomIn" aria-label="Zoom in">+</button>
            </div>
          </div>
        </div>

        <div class="summary-grid">
          <div class="field">
            <label for="v3dSelectA">${escapeHtml(t('modelALabel'))}</label>
            <select id="v3dSelectA" class="select">${build3DSourceOptions(snapshots, srcA)}</select>
          </div>
          <div class="field">
            <label for="v3dSelectB">${escapeHtml(t('modelBLabel'))}</label>
            <select id="v3dSelectB" class="select">${build3DSourceOptions(snapshots, srcB)}</select>
          </div>
        </div>
      </div>

      <div class="card stack">
        <div class="row-between wrap">
          <h3 class="card-title">${escapeHtml(t('liveSlidersTitle'))}</h3>
          <button type="button" class="btn btn-secondary btn-sm" id="v3dResetDemo">${escapeHtml(t('resetDemoBtn'))}</button>
        </div>
        <p class="hint" style="margin-top:-4px;">${escapeHtml(t('liveSlidersHint'))}</p>
        <div class="segmented" role="tablist">
          <button type="button" class="seg-btn ${isEditingA ? 'active' : ''}" data-slider-target="A">${escapeHtml(t('editModelA'))}</button>
          <button type="button" class="seg-btn ${!isEditingA ? 'active' : ''}" data-slider-target="B">${escapeHtml(t('editModelB'))}</button>
        </div>
        <div class="slider-grid">${slidersHtml}</div>
      </div>

      <div class="card stack-sm">
        <h3 class="card-title">${escapeHtml(t('compareTableTitle'))}</h3>
        <div id="v3dCompareTable">${renderCompareTableRows(modelA, modelB)}</div>
      </div>
    `;
  }

  function initBody3DViewer() {
    const canvas = $('#body3dCanvas');
    if (!canvas || !Body3D) return;
    const { modelA, modelB } = getResolved3DSources();
    body3dViewer = Body3D.createViewer(canvas, {
      modelA: modelA.values,
      modelB: modelB.values,
      mode: state.view3dMode,
      angle: state.view3dAngle,
      showRings: state.view3dShowRings,
      zoom: state.view3dZoom
    });
    const fallbackEl = $('#webglFallbackMsg');
    if (fallbackEl && body3dViewer && !body3dViewer.isWebGL) {
      fallbackEl.classList.remove('hidden');
    }
  }

  function renderBodyTab() {
    return `
      <div class="segmented segmented-3" role="tablist">
        <button type="button" role="tab" class="seg-btn ${state.bodySubtab === 'weight' ? 'active' : ''}" data-body-sub="weight">${escapeHtml(t('subtabWeight'))}</button>
        <button type="button" role="tab" class="seg-btn ${state.bodySubtab === 'measurements' ? 'active' : ''}" data-body-sub="measurements">${escapeHtml(t('subtabMeasurements'))}</button>
        <button type="button" role="tab" class="seg-btn ${state.bodySubtab === '3d' ? 'active' : ''}" data-body-sub="3d">${escapeHtml(t('subtab3d'))}</button>
      </div>
      ${state.bodySubtab === 'weight'
        ? renderWeightSection()
        : (state.bodySubtab === 'measurements' ? renderMeasurementsSection() : renderBody3DSection())}
    `;
  }

  function avgSinceDays(records, days) {
    const cutoff = Date.now() - days * 86400000;
    const vals = records
      .filter((r) => new Date(r.timestamp).getTime() >= cutoff)
      .map((r) => Number(r.value))
      .filter((v) => Number.isFinite(v));
    if (!vals.length) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  }

  function renderGlucose() {
    const latest = state.glucose[0] || null;
    const avg7 = avgSinceDays(state.glucose, 7);
    const avg30 = avgSinceDays(state.glucose, 30);
    const minT = Number(state.preferences.glucoseMin) || 900;
    const maxT = Number(state.preferences.glucoseMax) || 1100;
    const chartPoints = [...state.glucose].reverse();

    const historyHtml = state.glucose.length
      ? state.glucose.map((rec) => {
          const v = Number(rec.value);
          const inRange = v >= minT && v <= maxT;
          return `
            <div class="history-item">
              <div class="history-main">
                <div class="row-gap wrap">
                  <span class="history-value">${escapeHtml(formatNumber(v, 0))} mg/L</span>
                  <span class="badge ${inRange ? 'badge-success' : 'badge-amber'}">${escapeHtml(t('ctx_' + (rec.context || 'fasting')))}</span>
                </div>
                <div class="history-meta">${escapeHtml(I18N.formatDateTime(rec.timestamp, state.lang))}</div>
                ${rec.notes ? `<div class="history-notes">${escapeHtml(rec.notes)}</div>` : ''}
              </div>
              <button type="button" class="btn btn-ghost-danger" data-del-store="glucose" data-del-id="${escapeHtml(rec.id)}">${escapeHtml(t('delete'))}</button>
            </div>
          `;
        }).join('')
      : `<p class="muted">${escapeHtml(t('noDataYet'))}</p>`;

    return `
      <h2 class="section-title">${escapeHtml(t('glucoseTitle'))}</h2>

      <div class="summary-grid-3">
        <div class="stat-box">
          <div class="stat-label">${escapeHtml(t('latest'))}</div>
          <div class="stat-value">${latest ? escapeHtml(formatNumber(latest.value, 0)) : '—'}</div>
          <div class="stat-sub">mg/L</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">${escapeHtml(t('avg7d'))}</div>
          <div class="stat-value">${avg7 !== null ? escapeHtml(formatNumber(avg7, 0)) : '—'}</div>
          <div class="stat-sub">mg/L</div>
        </div>
        <div class="stat-box">
          <div class="stat-label">${escapeHtml(t('avg30d'))}</div>
          <div class="stat-value">${avg30 !== null ? escapeHtml(formatNumber(avg30, 0)) : '—'}</div>
          <div class="stat-sub">mg/L</div>
        </div>
      </div>

      <div class="card stack">
        <div class="row-between wrap">
          <h3 class="card-title">${escapeHtml(t('glucoseChartTitle'))}</h3>
          <button type="button" id="toggleGlucRangeBtn" class="badge badge-teal" style="border: 1px solid #99f6e4; cursor: pointer;">
            ${escapeHtml(t('targetRangeLabel', { min: minT, max: maxT }))} · ${escapeHtml(t('editRangeBtn'))}
          </button>
        </div>
        ${state.editingGlucoseRange ? `
          <form id="inlineGlucRangeForm" class="stack" style="background: var(--surface-muted); border: 1px solid var(--border); border-radius: var(--radius-sm); padding: 12px;">
            <div class="summary-grid">
              <div class="field">
                <label for="inlineGlucMin">${escapeHtml(t('glucoseMinLabel'))}</label>
                <input id="inlineGlucMin" type="number" min="1" max="5000" step="1" class="input" value="${escapeHtml(minT)}" required>
              </div>
              <div class="field">
                <label for="inlineGlucMax">${escapeHtml(t('glucoseMaxLabel'))}</label>
                <input id="inlineGlucMax" type="number" min="2" max="10000" step="1" class="input" value="${escapeHtml(maxT)}" required>
              </div>
            </div>
            <div class="row-gap">
              <button type="button" id="cancelGlucRangeBtn" class="btn btn-secondary btn-sm flex-1">${escapeHtml(t('cancel'))}</button>
              <button type="submit" class="btn btn-primary btn-sm flex-1">${escapeHtml(t('saveRangeBtn'))}</button>
            </div>
          </form>
        ` : ''}
        ${renderLineChartSVG(chartPoints, { unit: 'mg/L', bandMin: minT, bandMax: maxT, ariaLabel: t('glucoseChartTitle') })}
      </div>

      <div class="card stack">
        <form id="glucoseForm" class="stack">
          <div class="summary-grid">
            <div class="field">
              <label for="glucoseValue">${escapeHtml(t('glucoseInputLabel'))}</label>
              <input id="glucoseValue" type="text" inputmode="decimal" class="input" placeholder="${escapeHtml(t('glucosePlaceholder'))}" required>
            </div>
            <div class="field">
              <label for="glucoseContext">${escapeHtml(t('glucoseContextLabel'))}</label>
              <select id="glucoseContext" class="select">
                <option value="fasting" selected>${escapeHtml(t('ctx_fasting'))}</option>
                <option value="before_meal">${escapeHtml(t('ctx_before_meal'))}</option>
                <option value="after_meal">${escapeHtml(t('ctx_after_meal'))}</option>
                <option value="other">${escapeHtml(t('ctx_other'))}</option>
              </select>
            </div>
          </div>
          <p class="hint" style="margin-top:-4px;">${escapeHtml(t('glucoseUnitHint'))}</p>
          <div class="field">
            <label for="glucoseDateTime">${escapeHtml(t('dateTimeLabel'))}</label>
            <input id="glucoseDateTime" type="datetime-local" class="input" value="${escapeHtml(toLocalDateTimeInput(new Date()))}" required>
          </div>
          <div class="field">
            <label for="glucoseNotes">${escapeHtml(t('notesLabel'))}</label>
            <input id="glucoseNotes" type="text" class="input" placeholder="${escapeHtml(t('notesPlaceholder'))}">
          </div>
          <button type="submit" class="btn btn-primary btn-full">${escapeHtml(t('saveGlucoseBtn'))}</button>
        </form>
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('glucoseHistoryTitle'))}</h3>
        <div class="history-list">${historyHtml}</div>
      </div>
    `;
  }

  function renderSecurity() {
    const cryptoOk = Storage.isCryptoAvailable();
    const totalEntries = state.injections.length + state.weights.length + state.measurements.length + state.glucose.length;
    const backupLabel = state.lastBackupAt ? I18N.formatDateTime(state.lastBackupAt, state.lang) : t('never');
    const { day, timeStr } = getScheduleParts();

    const dayOptions = [0, 1, 2, 3, 4, 5, 6].map((d) =>
      `<option value="${d}" ${d === day ? 'selected' : ''}>${escapeHtml(t('day_' + d))}</option>`
    ).join('');

    let encryptionBody = '';
    if (!cryptoOk) {
      encryptionBody = `
        <div class="card card-amber stack-sm">
          <strong>${escapeHtml(t('cryptoUnavailableTitle'))}</strong>
          <p class="muted">${escapeHtml(t('cryptoUnavailableDesc'))}</p>
        </div>
      `;
    } else if (!state.encryptionEnabled) {
      encryptionBody = `
        <form id="enableEncForm" class="stack">
          <div class="field">
            <label for="encNewPass">${escapeHtml(t('newPassphraseLabel'))}</label>
            <input id="encNewPass" type="password" class="input" minlength="4" required>
          </div>
          <div class="field">
            <label for="encConfirmPass">${escapeHtml(t('confirmPassphraseLabel'))}</label>
            <input id="encConfirmPass" type="password" class="input" minlength="4" required>
          </div>
          <button type="submit" class="btn btn-primary btn-full">${escapeHtml(t('enableEncryptionBtn'))}</button>
        </form>
      `;
    } else {
      encryptionBody = `
        <div class="row-gap wrap">
          <span class="badge badge-success">${escapeHtml(t('enabled'))}</span>
          <button type="button" class="btn btn-secondary btn-sm" id="lockNowBtn">${escapeHtml(t('lockNow'))}</button>
        </div>
        <form id="changeEncForm" class="stack" style="margin-top:8px;">
          <div class="field">
            <label for="encCurPass">${escapeHtml(t('currentPassphraseLabel'))}</label>
            <input id="encCurPass" type="password" class="input" required>
          </div>
          <div class="field">
            <label for="encNextPass">${escapeHtml(t('newPassphraseLabel'))}</label>
            <input id="encNextPass" type="password" class="input" minlength="4" required>
          </div>
          <button type="submit" class="btn btn-secondary btn-full">${escapeHtml(t('changePassphraseBtn'))}</button>
        </form>
        <button type="button" class="btn btn-ghost-danger btn-full" id="disableEncBtn" style="margin-top:4px;">${escapeHtml(t('disableEncryptionBtn'))}</button>
      `;
    }

    return `
      <h2 class="section-title">${escapeHtml(t('securityTitle'))}</h2>

      <div class="card stack-sm">
        <div class="row-between">
          <h3 class="card-title">${escapeHtml(t('languageCardTitle'))}</h3>
          <div class="pill-group">
            <button type="button" class="pill-btn ${state.lang === 'en' ? 'active' : ''}" data-set-lang="en">English</button>
            <button type="button" class="pill-btn ${state.lang === 'fr' ? 'active' : ''}" data-set-lang="fr">Français</button>
          </div>
        </div>
      </div>

      <div class="card stack-sm">
        <h3 class="card-title">${escapeHtml(t('storageStatusTitle'))}</h3>
        <div class="kv-row">
          <span class="kv-key">${escapeHtml(t('storageModeLabel'))}</span>
          <span class="kv-val">${escapeHtml(t('storageModeValue'))}</span>
        </div>
        <div class="kv-row">
          <span class="kv-key">${escapeHtml(t('persistentLabel'))}</span>
          <span class="kv-val">${state.persisted ? escapeHtml(t('persistentGranted')) : escapeHtml(t('persistentNotGranted'))}</span>
        </div>
        <div class="kv-row">
          <span class="kv-key">${escapeHtml(t('cryptoLabel'))}</span>
          <span class="kv-val">${cryptoOk ? escapeHtml(t('active')) : escapeHtml(t('disabled'))}</span>
        </div>
        <div class="kv-row">
          <span class="kv-key">${escapeHtml(t('lockStatusLabel'))}</span>
          <span class="kv-val">${state.encryptionEnabled ? escapeHtml(t('enabled')) : escapeHtml(t('disabled'))}</span>
        </div>
        <div class="kv-row">
          <span class="kv-key">${escapeHtml(t('lastBackupLabel'))}</span>
          <span class="kv-val">${escapeHtml(backupLabel)}</span>
        </div>
        <div class="kv-row">
          <span class="kv-key">${escapeHtml(t('entriesCountLabel'))}</span>
          <span class="kv-val">${totalEntries}</span>
        </div>
        ${state.persistSupported && !state.persisted
          ? `<button type="button" class="btn btn-secondary btn-sm" id="requestPersistBtn" style="margin-top:8px;">${escapeHtml(t('requestPersistBtn'))}</button>`
          : ''}
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('encryptionCardTitle'))}</h3>
        <p class="muted">${escapeHtml(t('encryptionDesc'))}</p>
        ${encryptionBody}
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('backupCardTitle'))}</h3>
        <p class="muted">${escapeHtml(t('backupDesc'))}</p>
        ${cryptoOk ? `<button type="button" class="btn btn-primary btn-full" id="exportEncBtn">${escapeHtml(t('exportEncryptedBtn'))}</button>` : ''}
        <button type="button" class="btn btn-secondary btn-full" id="exportPlainBtn">${escapeHtml(t('exportPlainBtn'))}</button>
        <button type="button" class="btn btn-secondary btn-full" id="exportCsvBtn">${escapeHtml(t('exportCsvBtn'))}</button>
        <button type="button" class="btn btn-secondary btn-full" id="importBackupBtn">${escapeHtml(t('importBackupBtn'))}</button>
      </div>

      <div class="card stack">
        <h3 class="card-title">${escapeHtml(t('preferencesCardTitle'))}</h3>
        <form id="prefsForm" class="stack">
          <div class="summary-grid">
            <div class="field">
              <label for="prefDay">${escapeHtml(t('reminderDayLabel'))}</label>
              <select id="prefDay" class="select">${dayOptions}</select>
            </div>
            <div class="field">
              <label for="prefTime">${escapeHtml(t('reminderTimeLabel'))}</label>
              <input id="prefTime" type="time" class="input" value="${escapeHtml(timeStr)}" required>
            </div>
          </div>
          <div class="summary-grid">
            <div class="field">
              <label for="prefGlucMin">${escapeHtml(t('glucoseMinLabel'))}</label>
              <input id="prefGlucMin" type="number" class="input" value="${escapeHtml(state.preferences.glucoseMin)}" required>
            </div>
            <div class="field">
              <label for="prefGlucMax">${escapeHtml(t('glucoseMaxLabel'))}</label>
              <input id="prefGlucMax" type="number" class="input" value="${escapeHtml(state.preferences.glucoseMax)}" required>
            </div>
          </div>
          <div class="field">
            <label for="prefHeightCm">${escapeHtml(t('heightLabel'))}</label>
            <input id="prefHeightCm" type="number" min="120" max="230" class="input" value="${escapeHtml(state.preferences.heightCm || 175)}" required>
          </div>
          <div class="row-gap wrap">
            <button type="submit" class="btn btn-primary flex-1">${escapeHtml(t('savePreferencesBtn'))}</button>
            <button type="button" class="btn btn-secondary flex-1" id="secIcsBtn">${escapeHtml(t('addCalendarBtn'))}</button>
          </div>
        </form>
      </div>

      <div class="card card-danger stack">
        <h3 class="card-title" style="color: var(--danger);">${escapeHtml(t('dangerCardTitle'))}</h3>
        <p class="muted">${escapeHtml(t('dangerDesc'))}</p>
        <button type="button" class="btn btn-danger btn-full" id="clearAllBtn">${escapeHtml(t('clearAllBtn'))}</button>
      </div>
    `;
  }

  function render() {
    destroyBody3DViewer();
    const main = $('#mainContent');
    if (!main) return;
    if (state.tab === 'overview') main.innerHTML = renderOverview();
    else if (state.tab === 'injections') main.innerHTML = renderInjections();
    else if (state.tab === 'body') main.innerHTML = renderBodyTab();
    else if (state.tab === 'glucose') main.innerHTML = renderGlucose();
    else if (state.tab === 'security') main.innerHTML = renderSecurity();

    bindTabEvents();
    if (state.tab === 'body' && state.bodySubtab === '3d') {
      initBody3DViewer();
    }
  }

  function setLanguage(lang) {
    if (lang !== 'en' && lang !== 'fr') return;
    state.lang = lang;
    try {
      localStorage.setItem('healthtrack_lang', lang);
    } catch (_) {}
    updateChrome();
    render();
  }

  function navigateTo(target) {
    if (target === 'body-weight') {
      state.tab = 'body';
      state.bodySubtab = 'weight';
    } else if (target === 'body-measurements') {
      state.tab = 'body';
      state.bodySubtab = 'measurements';
    } else if (target === 'body-3d') {
      state.tab = 'body';
      state.bodySubtab = '3d';
    } else {
      state.tab = target;
    }
    updateChrome();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function updateBodyMapSelection(zone) {
    state.selectedInjectionSite = zone;
    const select = $('#injSiteSelect');
    if (select) select.value = zone;
    const badge = $('#selectedSiteBadge');
    if (badge) badge.textContent = t('zone_' + zone);
    const lastInj = getLastInjection();
    const lastSite = lastInj ? lastInj.site : null;

    document.querySelectorAll('.body-hotspot').forEach((el) => {
      const z = el.getAttribute('data-zone');
      el.classList.toggle('selected', z === zone);
      el.classList.toggle('last-used', z !== zone && z === lastSite);
    });
  }

  function bindTabEvents() {
    // Quick navigation buttons
    document.querySelectorAll('[data-goto]').forEach((btn) => {
      btn.addEventListener('click', () => navigateTo(btn.getAttribute('data-goto')));
    });

    // Language pills inside Security
    document.querySelectorAll('[data-set-lang]').forEach((btn) => {
      btn.addEventListener('click', () => setLanguage(btn.getAttribute('data-set-lang')));
    });

    // Delete buttons
    document.querySelectorAll('[data-del-store]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (!window.confirm(t('confirmDelete'))) return;
        const store = btn.getAttribute('data-del-store');
        const id = btn.getAttribute('data-del-id');
        await Storage.deleteRecord(store, id);
        showToast(t('deletedToast'));
        await refreshData();
      });
    });

    // ICS buttons
    const overviewIcsBtn = $('#overviewIcsBtn');
    if (overviewIcsBtn) overviewIcsBtn.addEventListener('click', downloadICS);
    const downloadIcsBtn = $('#downloadIcsBtn');
    if (downloadIcsBtn) downloadIcsBtn.addEventListener('click', downloadICS);
    const secIcsBtn = $('#secIcsBtn');
    if (secIcsBtn) secIcsBtn.addEventListener('click', downloadICS);

    // Injection tab events
    document.querySelectorAll('.body-hotspot').forEach((el) => {
      const selectHandler = () => updateBodyMapSelection(el.getAttribute('data-zone'));
      el.addEventListener('click', selectHandler);
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectHandler();
        }
      });
    });

    const injSiteSelect = $('#injSiteSelect');
    if (injSiteSelect) {
      injSiteSelect.addEventListener('change', () => updateBodyMapSelection(injSiteSelect.value));
    }

    const browserNotifToggle = $('#browserNotifToggle');
    if (browserNotifToggle) {
      browserNotifToggle.addEventListener('change', async () => {
        if (browserNotifToggle.checked) {
          if (typeof Notification === 'undefined') {
            showToast(t('browserNotifUnsupported'));
            browserNotifToggle.checked = false;
            return;
          }
          const perm = await Notification.requestPermission();
          if (perm !== 'granted') {
            showToast(t('browserNotifDenied'));
            browserNotifToggle.checked = false;
            return;
          }
          state.preferences = await Storage.savePreferences({ browserNotifEnabled: true });
          showToast(t('browserNotifOn'));
        } else {
          state.preferences = await Storage.savePreferences({ browserNotifEnabled: false });
          showToast(t('browserNotifOff'));
        }
      });
    }

    const injForm = $('#injectionForm');
    if (injForm) {
      injForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const dtVal = $('#injDateTime').value;
        const ts = dtVal ? new Date(dtVal).toISOString() : new Date().toISOString();
        const site = $('#injSiteSelect').value || state.selectedInjectionSite;
        const dose = $('#injDose').value.trim();
        const notes = $('#injNotes').value.trim();

        await Storage.saveRecord('injections', { timestamp: ts, site, dose, notes });
        showToast(t('savedToast'));
        await refreshData();
      });
    }

    // Weight & Body subtabs
    document.querySelectorAll('[data-body-sub]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.bodySubtab = btn.getAttribute('data-body-sub');
        render();
      });
    });

    document.querySelectorAll('[data-wrange]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.weightRange = btn.getAttribute('data-wrange');
        render();
      });
    });

    const weightForm = $('#weightForm');
    if (weightForm) {
      weightForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const val = parseDecimal($('#weightValue').value);
        if (!Number.isFinite(val) || val <= 0 || val > 500) {
          showToast(t('requiredField'));
          return;
        }
        const dateVal = $('#weightDate').value;
        const ts = dateVal ? new Date(`${dateVal}T08:00:00`).toISOString() : new Date().toISOString();
        const notes = $('#weightNotes').value.trim();
        await Storage.saveRecord('weights', { timestamp: ts, value: val, notes });
        showToast(t('savedToast'));
        await refreshData();
      });
    }

    const measureChartZone = $('#measureChartZone');
    if (measureChartZone) {
      measureChartZone.addEventListener('change', () => {
        state.selectedMeasureZone = measureChartZone.value;
        render();
      });
    }

    const measForm = $('#measurementsForm');
    if (measForm) {
      measForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const values = {};
        let count = 0;
        for (const z of MEASUREMENT_ZONES) {
          const el = $(`#mzone_${z}`);
          if (!el) continue;
          const raw = el.value.trim();
          if (raw === '') continue;
          const num = parseDecimal(raw);
          if (!Number.isFinite(num) || num <= 0 || num > 400) {
            showToast(t('requiredField'));
            el.focus();
            return;
          }
          values[z] = num;
          count += 1;
        }
        if (count === 0) {
          showToast(t('measurementsNeedOne'));
          return;
        }
        const dateVal = $('#measDate').value;
        const ts = dateVal ? new Date(`${dateVal}T09:00:00`).toISOString() : new Date().toISOString();
        const notes = $('#measNotes').value.trim();
        await Storage.saveRecord('measurements', { timestamp: ts, values, notes });
        showToast(t('savedToast'));
        await refreshData();
      });
    }

    // Glucose target range inline editor
    const toggleGlucRangeBtn = $('#toggleGlucRangeBtn');
    if (toggleGlucRangeBtn) {
      toggleGlucRangeBtn.addEventListener('click', () => {
        state.editingGlucoseRange = !state.editingGlucoseRange;
        render();
      });
    }

    const cancelGlucRangeBtn = $('#cancelGlucRangeBtn');
    if (cancelGlucRangeBtn) {
      cancelGlucRangeBtn.addEventListener('click', () => {
        state.editingGlucoseRange = false;
        render();
      });
    }

    const inlineGlucRangeForm = $('#inlineGlucRangeForm');
    if (inlineGlucRangeForm) {
      inlineGlucRangeForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const gMin = Number($('#inlineGlucMin').value);
        const gMax = Number($('#inlineGlucMax').value);
        if (!Number.isFinite(gMin) || !Number.isFinite(gMax) || gMin <= 0 || gMin >= gMax) {
          showToast(t('rangeInvalid'));
          return;
        }
        state.preferences = await Storage.savePreferences({
          glucoseMin: gMin,
          glucoseMax: gMax
        });
        state.editingGlucoseRange = false;
        showToast(t('rangeSavedToast'));
        render();
      });
    }

    // Glucose form
    const glucForm = $('#glucoseForm');
    if (glucForm) {
      glucForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const val = parseDecimal($('#glucoseValue').value);
        if (!Number.isFinite(val) || val <= 0 || val > 10000) {
          showToast(t('requiredField'));
          return;
        }
        const dtVal = $('#glucoseDateTime').value;
        const ts = dtVal ? new Date(dtVal).toISOString() : new Date().toISOString();
        const context = $('#glucoseContext').value || 'fasting';
        const notes = $('#glucoseNotes').value.trim();
        await Storage.saveRecord('glucose', { timestamp: ts, value: val, context, notes });
        showToast(t('savedToast'));
        await refreshData();
      });
    }

    // Security tab events
    const reqPersistBtn = $('#requestPersistBtn');
    if (reqPersistBtn) {
      reqPersistBtn.addEventListener('click', async () => {
        const res = await Storage.requestPersistentStorage();
        state.persisted = res.persisted;
        showToast(res.persisted ? t('persistentGranted') : t('persistentNotGranted'));
        render();
      });
    }

    const enableEncForm = $('#enableEncForm');
    if (enableEncForm) {
      enableEncForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const p1 = $('#encNewPass').value;
        const p2 = $('#encConfirmPass').value;
        if (p1.length < 4) {
          showToast(t('passphraseTooShort'));
          return;
        }
        if (p1 !== p2) {
          showToast(t('passphraseMismatch'));
          return;
        }
        try {
          await Storage.enableEncryption(p1);
          showToast(t('encryptionEnabledToast'));
          await refreshData();
        } catch (_) {
          showToast(t('errorGeneric'));
        }
      });
    }

    const lockNowBtn = $('#lockNowBtn');
    if (lockNowBtn) {
      lockNowBtn.addEventListener('click', () => {
        Storage.lock();
        refreshData();
      });
    }

    const changeEncForm = $('#changeEncForm');
    if (changeEncForm) {
      changeEncForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const cur = $('#encCurPass').value;
        const next = $('#encNextPass').value;
        if (next.length < 4) {
          showToast(t('passphraseTooShort'));
          return;
        }
        try {
          await Storage.changePassphrase(cur, next);
          showToast(t('encryptionChangedToast'));
          await refreshData();
        } catch (err) {
          showToast(err.message === 'WRONG_PASSPHRASE' ? t('wrongPassphrase') : t('errorGeneric'));
        }
      });
    }

    const disableEncBtn = $('#disableEncBtn');
    if (disableEncBtn) {
      disableEncBtn.addEventListener('click', async () => {
        const cur = await askPassphrase({
          title: t('disableEncryptionBtn'),
          desc: t('currentPassphraseLabel'),
          confirmLabel: t('disableEncryptionBtn')
        });
        if (!cur) return;
        try {
          await Storage.disableEncryption(cur);
          showToast(t('encryptionDisabledToast'));
          await refreshData();
        } catch (err) {
          showToast(err.message === 'WRONG_PASSPHRASE' ? t('wrongPassphrase') : t('errorGeneric'));
        }
      });
    }

    const exportEncBtn = $('#exportEncBtn');
    if (exportEncBtn) {
      exportEncBtn.addEventListener('click', async () => {
        const pass = Storage.getActivePassphrase() || await askPassphrase({
          title: t('exportEncryptedBtn'),
          desc: t('exportEncryptedPrompt'),
          confirmLabel: t('save')
        });
        if (!pass) return;
        const json = await Storage.exportBackup({ encryptWithPassphrase: pass });
        downloadBlob(json, `healthtrack-backup-encrypted-${toLocalDateInput()}.json`, 'application/json');
        showToast(t('backupExportedToast'));
        await refreshData();
      });
    }

    const exportPlainBtn = $('#exportPlainBtn');
    if (exportPlainBtn) {
      exportPlainBtn.addEventListener('click', async () => {
        const json = await Storage.exportBackup();
        downloadBlob(json, `healthtrack-backup-${toLocalDateInput()}.json`, 'application/json');
        showToast(t('backupExportedToast'));
        await refreshData();
      });
    }

    const exportCsvBtn = $('#exportCsvBtn');
    if (exportCsvBtn) {
      exportCsvBtn.addEventListener('click', async () => {
        const csv = await Storage.exportCSV(state.lang);
        downloadBlob(csv, `healthtrack-export-${toLocalDateInput()}.csv`, 'text/csv;charset=utf-8');
        showToast(t('csvExportedToast'));
      });
    }

    const importBackupBtn = $('#importBackupBtn');
    if (importBackupBtn) {
      importBackupBtn.addEventListener('click', () => {
        const input = $('#importFileInput');
        input.value = '';
        input.click();
      });
    }

    const prefsForm = $('#prefsForm');
    if (prefsForm) {
      prefsForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const rDay = Number($('#prefDay').value);
        const rTime = $('#prefTime').value || '17:00';
        const gMin = Number($('#prefGlucMin').value);
        const gMax = Number($('#prefGlucMax').value);
        const heightCm = Math.max(120, Math.min(230, Number($('#prefHeightCm').value) || 175));
        if (!Number.isFinite(gMin) || !Number.isFinite(gMax) || gMin >= gMax) {
          showToast(t('rangeInvalid'));
          return;
        }
        state.preferences = await Storage.savePreferences({
          reminderDay: rDay,
          reminderTime: rTime,
          glucoseMin: gMin,
          glucoseMax: gMax,
          heightCm
        });
        showToast(t('preferencesSavedToast'));
        render();
      });
    }

    // 3D Body Comparison events
    document.querySelectorAll('[data-v3d-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view3dMode = btn.getAttribute('data-v3d-mode');
        render();
      });
    });

    document.querySelectorAll('[data-v3d-angle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.view3dAngle = btn.getAttribute('data-v3d-angle');
        document.querySelectorAll('[data-v3d-angle]').forEach((b) =>
          b.classList.toggle('active', b === btn)
        );
        if (body3dViewer) body3dViewer.setAngle(state.view3dAngle);
      });
    });

    const v3dRingsToggle = $('#v3dRingsToggle');
    if (v3dRingsToggle) {
      v3dRingsToggle.addEventListener('change', () => {
        state.view3dShowRings = v3dRingsToggle.checked;
        if (body3dViewer) body3dViewer.setShowRings(state.view3dShowRings);
      });
    }

    const v3dZoomIn = $('#v3dZoomIn');
    if (v3dZoomIn) {
      v3dZoomIn.addEventListener('click', () => {
        state.view3dZoom = Math.min(1.85, state.view3dZoom + 0.15);
        if (body3dViewer) body3dViewer.setZoom(state.view3dZoom);
      });
    }

    const v3dZoomOut = $('#v3dZoomOut');
    if (v3dZoomOut) {
      v3dZoomOut.addEventListener('click', () => {
        state.view3dZoom = Math.max(0.75, state.view3dZoom - 0.15);
        if (body3dViewer) body3dViewer.setZoom(state.view3dZoom);
      });
    }

    const body3dHeight = $('#body3dHeight');
    if (body3dHeight) {
      body3dHeight.addEventListener('change', async () => {
        const val = Math.max(120, Math.min(230, Number(body3dHeight.value) || 175));
        body3dHeight.value = val;
        state.preferences = await Storage.savePreferences({ heightCm: val });
        const { modelA, modelB } = getResolved3DSources();
        if (body3dViewer) body3dViewer.setModels(modelA.values, modelB.values);
        const tableEl = $('#v3dCompareTable');
        if (tableEl) tableEl.innerHTML = renderCompareTableRows(modelA, modelB);
      });
    }

    const v3dSelectA = $('#v3dSelectA');
    if (v3dSelectA) {
      v3dSelectA.addEventListener('change', () => {
        state.view3dSourceA = v3dSelectA.value;
        render();
      });
    }

    const v3dSelectB = $('#v3dSelectB');
    if (v3dSelectB) {
      v3dSelectB.addEventListener('change', () => {
        state.view3dSourceB = v3dSelectB.value;
        render();
      });
    }

    const v3dResetDemo = $('#v3dResetDemo');
    if (v3dResetDemo) {
      v3dResetDemo.addEventListener('click', () => {
        state.view3dSourceA = 'demo_a';
        state.view3dSourceB = 'demo_b';
        state.customModelA = { ...DEFAULT_DEMO_A };
        state.customModelB = { ...DEFAULT_DEMO_B };
        render();
      });
    }

    document.querySelectorAll('[data-slider-target]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.slidersTarget = btn.getAttribute('data-slider-target');
        render();
      });
    });

    document.querySelectorAll('[data-slider-zone]').forEach((slider) => {
      slider.addEventListener('input', () => {
        const zone = slider.getAttribute('data-slider-zone');
        const val = Number(slider.value);
        const isA = state.slidersTarget === 'A';
        const { modelA, modelB } = getResolved3DSources();

        // Seed custom model from currently displayed model the first time a slider moves
        if (isA && state.view3dSourceA !== 'custom') {
          state.customModelA = { ...modelA.values };
          state.view3dSourceA = 'custom';
          const sel = $('#v3dSelectA');
          if (sel) sel.value = 'custom';
        } else if (!isA && state.view3dSourceB !== 'custom') {
          state.customModelB = { ...modelB.values };
          state.view3dSourceB = 'custom';
          const sel = $('#v3dSelectB');
          if (sel) sel.value = 'custom';
        }

        if (isA) state.customModelA[zone] = val;
        else state.customModelB[zone] = val;

        const valLabel = $(`#sval_${zone}`);
        if (valLabel) valLabel.textContent = `${formatNumber(val, 1)} cm`;

        const updated = getResolved3DSources();
        if (body3dViewer) {
          body3dViewer.setModels(
            isA ? updated.modelA.values : null,
            !isA ? updated.modelB.values : null,
            { quality: 'fast' }
          );
          if (body3dHighResTimer) clearTimeout(body3dHighResTimer);
          body3dHighResTimer = setTimeout(() => {
            body3dHighResTimer = null;
            if (!body3dViewer) return;
            const settled = getResolved3DSources();
            body3dViewer.setModels(
              isA ? settled.modelA.values : null,
              !isA ? settled.modelB.values : null,
              { quality: 'high' }
            );
          }, 140);
        }
        const badgeALabel = $('#v3dBadgeALabel');
        if (badgeALabel) badgeALabel.textContent = updated.modelA.label;
        const badgeBLabel = $('#v3dBadgeBLabel');
        if (badgeBLabel) badgeBLabel.textContent = updated.modelB.label;
        const badgeA = $('#v3dBadgeABelly');
        if (badgeA) badgeA.textContent = `${t('mzone_belly')}: ${formatNumber(updated.modelA.values.belly, 0)} cm`;
        const badgeB = $('#v3dBadgeBBelly');
        if (badgeB) badgeB.textContent = `${t('mzone_belly')}: ${formatNumber(updated.modelB.values.belly, 0)} cm`;

        const tableEl = $('#v3dCompareTable');
        if (tableEl) tableEl.innerHTML = renderCompareTableRows(updated.modelA, updated.modelB);
      });
    });

    const clearAllBtn = $('#clearAllBtn');
    if (clearAllBtn) {
      clearAllBtn.addEventListener('click', async () => {
        if (!window.confirm(t('confirmClearAll'))) return;
        await Storage.clearAllData();
        showToast(t('clearedToast'));
        await refreshData();
      });
    }
  }

  // Supplemental open-app reminder check every 60s
  async function checkOpenAppReminder() {
    if (!state.preferences.browserNotifEnabled) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    const now = new Date();
    const { day, hour, minute } = getScheduleParts();
    if (now.getDay() !== day) return;
    const nowMins = now.getHours() * 60 + now.getMinutes();
    const schedMins = hour * 60 + minute;
    if (nowMins >= schedMins && nowMins < schedMins + 30) {
      const key = `${toLocalDateInput(now)}-${day}-${hour}:${minute}`;
      if (state.preferences.lastNotifiedKey === key) return;
      state.preferences = await Storage.savePreferences({ lastNotifiedKey: key });
      try {
        new Notification(t('icsSummary'), { body: t('browserNotifTriggered'), icon: './icon-192.png' });
      } catch (_) {}
      showToast(t('browserNotifTriggered'));
    }
  }

  // Global wiring
  function initGlobalEvents() {
    $('#langToggle').addEventListener('click', () => {
      setLanguage(state.lang === 'en' ? 'fr' : 'en');
    });

    $('#lockBtn').addEventListener('click', () => {
      Storage.lock();
      refreshData();
    });

    document.querySelectorAll('.nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        navigateTo(btn.getAttribute('data-tab'));
      });
    });

    $('#unlockForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('#unlockInput');
      const err = $('#unlockError');
      err.classList.add('hidden');
      const ok = await Storage.unlock(input.value);
      if (!ok) {
        err.textContent = t('wrongPassphrase');
        err.classList.remove('hidden');
        return;
      }
      input.value = '';
      await refreshData();
    });

    $('#importFileInput').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const text = await file.text();
      let data;
      try {
        data = await Storage.parseBackup(text);
      } catch (err) {
        if (err.message === 'NEEDS_PASSPHRASE') {
          const pass = await askPassphrase({
            title: t('importBackupBtn'),
            desc: t('importEncryptedPrompt'),
            confirmLabel: t('unlockBtn')
          });
          if (!pass) return;
          try {
            data = await Storage.parseBackup(text, pass);
          } catch (err2) {
            showToast(err2.message === 'WRONG_PASSPHRASE' ? t('wrongPassphrase') : t('importInvalidFile'));
            return;
          }
        } else {
          showToast(t('importInvalidFile'));
          return;
        }
      }
      const count = await Storage.importBackupData(data);
      showToast(t('importSuccessToast', { n: count }));
      await refreshData();
    });
  }

  function registerServiceWorker() {
    if ('serviceWorker' in navigator && window.location.protocol.startsWith('http')) {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch(() => {});
      });
    }
  }

  async function boot() {
    initGlobalEvents();
    registerServiceWorker();
    await Storage.openDB();
    await refreshData();
    if (reminderTimer) clearInterval(reminderTimer);
    reminderTimer = setInterval(checkOpenAppReminder, 60000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
