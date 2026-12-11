import {
  auditDashboardAccessibility,
  handleDialogFocusTrap,
} from './a11y.js';
import {
  checkBookingConflict,
  detectSlotConflictsTimed,
  isUrgentAppointment,
} from './conflicts.js';
import { generateAppointmentsDataset } from './data.js';
import { filterAppointmentsTimed, nowMs } from './filter.js';
import {
  clearPersistedState,
  readLocalState,
  readUrlState,
  writeLocalState,
  writeUrlState,
} from './persistence.js';
import {
  DEFAULT_DASHBOARD_CONFIG,
  loadDashboardConfig,
  validateBookingInput,
} from './validation.js';

const STATUS_CLASS_MAP = {
  Confirmed: 'status-confirmed',
  'Checked In': 'status-checked-in',
  Pending: 'status-pending',
  Completed: 'status-completed',
  Cancelled: 'status-cancelled',
};

/**
 * Safely escapes a value for CSV export and neutralizes spreadsheet formula injection.
 * @param {unknown} rawValue
 * @returns {string}
 */
function escapeCsvCell(rawValue) {
  let str = rawValue === null || rawValue === undefined ? '' : String(rawValue);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Pure Vanilla JavaScript Hospital Appointment Booking Dashboard.
 * Zero external runtime libraries or frameworks.
 */
export class HospitalBookingDashboard {
  /**
   * @param {HTMLElement} rootElement
   * @param {{
   *   configUrl?: string,
   *   fetchImpl?: typeof fetch,
   *   doc?: Document,
   *   storage?: Storage | null,
   *   locationObj?: Location | { pathname?: string, search?: string, hash?: string } | null,
   *   historyObj?: History | { replaceState?: Function } | null,
   *   initialAppointments?: unknown[],
   *   onRender?: (metrics: Record<string, number>) => void
   * }} [options]
   */
  constructor(rootElement, options = {}) {
    if (!rootElement) {
      throw new Error('HospitalBookingDashboard requires a valid root DOM element.');
    }

    this.root = rootElement;
    this.doc = options.doc || (typeof document !== 'undefined' ? document : null);
    if (!this.doc) {
      throw new Error('Document reference unavailable for HospitalBookingDashboard.');
    }

    this.configUrl = options.configUrl || '/config/dashboard-config.json';
    this.fetchImpl = options.fetchImpl;
    this.onRender = typeof options.onRender === 'function' ? options.onRender : null;
    this.customInitialAppointments = options.initialAppointments;

    if (options.storage !== undefined) {
      this.storage = options.storage;
    } else {
      try {
        this.storage = typeof window !== 'undefined' ? window.localStorage : null;
      } catch {
        this.storage = null;
      }
    }

    this.locationObj =
      options.locationObj !== undefined
        ? options.locationObj
        : typeof window !== 'undefined'
          ? window.location
          : null;
    this.historyObj =
      options.historyObj !== undefined
        ? options.historyObj
        : typeof window !== 'undefined'
          ? window.history
          : null;

    this.config = {
      ...DEFAULT_DASHBOARD_CONFIG,
      timingBudgets: { ...DEFAULT_DASHBOARD_CONFIG.timingBudgets },
      persistence: { ...DEFAULT_DASHBOARD_CONFIG.persistence },
      slotRules: {
        ...DEFAULT_DASHBOARD_CONFIG.slotRules,
        inactiveStatuses: [...DEFAULT_DASHBOARD_CONFIG.slotRules.inactiveStatuses],
        urgentDepartments: [...DEFAULT_DASHBOARD_CONFIG.slotRules.urgentDepartments],
        urgentAppointmentTypes: [...DEFAULT_DASHBOARD_CONFIG.slotRules.urgentAppointmentTypes],
      },
      departments: [...DEFAULT_DASHBOARD_CONFIG.departments],
      statuses: [...DEFAULT_DASHBOARD_CONFIG.statuses],
      appointmentTypes: [...DEFAULT_DASHBOARD_CONFIG.appointmentTypes],
    };
    this.configLoadErrors = [];
    this.configSource = 'pending';

    this.datasetMode = 'standard';
    this.appointments = [];
    this.customBookings = [];
    this.statusOverrides = Object.create(null);

    this.criteria = {
      query: '',
      department: 'all',
      status: 'all',
      appointmentType: 'all',
      urgentOnly: false,
      conflictsOnly: false,
      sortField: this.config.defaultSortField,
      sortDirection: this.config.defaultSortDirection,
    };

    this.currentPage = 1;
    this.pageSize = this.config.defaultPageSize;
    this.selectedAppointmentId = null;
    this.lastFilterResult = null;
    this.lastConflictResult = null;
    this._conflictsDirty = true;
    this.lastMetrics = {
      filterMs: 0,
      conflictMs: 0,
      renderMs: 0,
      totalMs: 0,
      matchedCount: 0,
      totalScanned: 0,
      urgentCount: 0,
      conflictCount: 0,
    };

    this.searchTimer = null;
    this.refs = Object.create(null);
    this.isInitialized = false;
    this.lastModalTrigger = null;
    this.lastDrawerTrigger = null;

    this._onKeyDown = (e) => this.handleGlobalKeyDown(e);
  }

  /**
   * Handles Escape, Tab focus trapping inside open dialogs, and `/` quick search focus.
   * @param {KeyboardEvent} e
   */
  handleGlobalKeyDown(e) {
    if (!e) return;

    const modalOpen =
      this.refs.modalBackdrop && !this.refs.modalBackdrop.classList.contains('hidden');
    const drawerOpen =
      this.refs.detailOverlay && !this.refs.detailOverlay.classList.contains('hidden');

    if (e.key === 'Escape') {
      if (modalOpen) {
        this.closeBookingModal();
        return;
      }
      if (drawerOpen) {
        this.closeDetailDrawer();
        return;
      }
    }

    if (e.key === 'Tab') {
      const activeEl = this.doc.activeElement || null;
      if (modalOpen && this.refs.modal) {
        handleDialogFocusTrap(e, this.refs.modal, activeEl);
        return;
      }
      if (drawerOpen && this.refs.drawer) {
        handleDialogFocusTrap(e, this.refs.drawer, activeEl);
        return;
      }
    }

    if (e.key === '/' && !modalOpen && !drawerOpen) {
      const activeTag =
        this.doc.activeElement && typeof this.doc.activeElement.tagName === 'string'
          ? this.doc.activeElement.tagName.toUpperCase()
          : '';
      if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA' && activeTag !== 'SELECT') {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        if (this.refs.searchInput && typeof this.refs.searchInput.focus === 'function') {
          this.refs.searchInput.focus();
        }
      }
    }
  }

  /**
   * Loads external JSON configuration, restores URL/localStorage state safely, renders shell, and binds events.
   */
  async init() {
    const configResult = await loadDashboardConfig(this.configUrl, this.fetchImpl);
    this.config = configResult.config;
    this.configLoadErrors = [...(configResult.errors || [])];
    this.configSource = configResult.source;
    this.pageSize = this.config.defaultPageSize;
    this.criteria.sortField = this.config.defaultSortField;
    this.criteria.sortDirection = this.config.defaultSortDirection;

    // 1. Restore persisted localStorage state safely
    const localResult = this.config.persistence.syncLocalStorage
      ? readLocalState(this.storage, this.config.persistence.storageKey, this.config)
      : { valid: true, found: false, errors: [], state: {} };

    if (!localResult.valid && localResult.errors.length > 0) {
      this.configLoadErrors.push(...localResult.errors);
    }

    if (localResult.found && localResult.state) {
      if (localResult.state.criteria) {
        this.criteria = { ...this.criteria, ...localResult.state.criteria };
      }
      if (localResult.state.datasetMode) {
        this.datasetMode = localResult.state.datasetMode;
      }
      if (localResult.state.pageSize) {
        this.pageSize = localResult.state.pageSize;
      }
      if (Array.isArray(localResult.state.customBookings)) {
        this.customBookings = localResult.state.customBookings;
      }
      if (localResult.state.statusOverrides) {
        this.statusOverrides = localResult.state.statusOverrides;
      }
    }

    // 2. Restore URL state (URL params take precedence over localStorage view preferences)
    const searchStr =
      this.locationObj && typeof this.locationObj.search === 'string'
        ? this.locationObj.search
        : '';
    const urlResult = this.config.persistence.syncUrl
      ? readUrlState(searchStr, this.config)
      : { hasParams: false, state: {}, errors: [] };

    if (urlResult.errors.length > 0) {
      this.configLoadErrors.push(...urlResult.errors);
    }

    if (urlResult.hasParams && urlResult.state) {
      const s = urlResult.state;
      if (s.query !== undefined) this.criteria.query = s.query;
      if (s.department !== undefined) this.criteria.department = s.department;
      if (s.status !== undefined) this.criteria.status = s.status;
      if (s.appointmentType !== undefined) this.criteria.appointmentType = s.appointmentType;
      if (s.urgentOnly !== undefined) this.criteria.urgentOnly = s.urgentOnly;
      if (s.conflictsOnly !== undefined) this.criteria.conflictsOnly = s.conflictsOnly;
      if (s.sortField !== undefined) this.criteria.sortField = s.sortField;
      if (s.sortDirection !== undefined) this.criteria.sortDirection = s.sortDirection;
      if (s.datasetMode !== undefined) this.datasetMode = s.datasetMode;
      if (s.pageSize !== undefined) this.pageSize = s.pageSize;
      if (s.currentPage !== undefined) this.currentPage = s.currentPage;
    }

    // 3. Build active dataset with custom bookings and status overrides applied
    if (this.customInitialAppointments !== undefined) {
      this.setAppointments(this.customInitialAppointments, false);
    } else {
      this.appointments = this.buildDatasetForMode(this.datasetMode);
    }

    this.buildShell();
    this.syncFilterInputsFromState();
    this.isInitialized = true;
    const renderMetrics = this.applyFiltersAndRender({ skipPersist: true });
    this.announce(
      `Loaded ${renderMetrics.filterResult.matchedCount} appointments in ${renderMetrics.totalMs.toFixed(1)} milliseconds.`,
    );

    return {
      configSource: this.configSource,
      configErrors: this.configLoadErrors,
      ...renderMetrics,
    };
  }

  /**
   * Generates dataset for a scale mode and overlays persisted custom bookings & status overrides.
   * @param {'standard' | 'large' | 'empty'} mode
   */
  buildDatasetForMode(mode) {
    let base = [];
    if (mode === 'large') {
      base = generateAppointmentsDataset(this.config.largeDatasetSize, this.config);
    } else if (mode === 'empty') {
      base = [];
    } else {
      base = generateAppointmentsDataset(this.config.standardDatasetSize, this.config);
    }

    const combined =
      this.customBookings.length > 0 ? [...this.customBookings, ...base] : base;

    const overrideIds = Object.keys(this.statusOverrides);
    if (overrideIds.length > 0) {
      for (let i = 0; i < combined.length; i += 1) {
        const rec = combined[i];
        if (rec && rec.id && this.statusOverrides[rec.id]) {
          rec.status = this.statusOverrides[rec.id];
          if (rec.status === 'Completed' || rec.status === 'Cancelled') {
            rec.waitMinutes = 0;
          }
        }
      }
    }

    return combined;
  }

  /**
   * Synchronizes input controls with restored criteria state.
   */
  syncFilterInputsFromState() {
    if (this.refs.searchInput) {
      this.refs.searchInput.value = this.criteria.query || '';
    }
    if (this.refs.typeSelect) {
      this.refs.typeSelect.value = this.criteria.appointmentType || 'all';
    }
    if (this.refs.pageSizeSelect) {
      this.refs.pageSizeSelect.value = String(this.pageSize);
    }
  }

  /**
   * Writes current view state, custom bookings, and status overrides to URL + localStorage.
   */
  persistState() {
    writeUrlState(
      {
        criteria: this.criteria,
        datasetMode: this.datasetMode,
        currentPage: this.currentPage,
        pageSize: this.pageSize,
      },
      this.config,
      this.locationObj,
      this.historyObj,
    );

    writeLocalState(
      this.storage,
      this.config.persistence.storageKey,
      {
        criteria: this.criteria,
        datasetMode: this.datasetMode,
        pageSize: this.pageSize,
        customBookings: this.customBookings,
        statusOverrides: this.statusOverrides,
      },
      this.config,
    );

    if (this.refs.persistedBookingsVal) {
      this.refs.persistedBookingsVal.textContent = `${this.customBookings.length} saved · ${Object.keys(this.statusOverrides).length} edits`;
    }
  }

  /**
   * Clears URL query parameters and localStorage saved data without crashing.
   */
  clearAllSavedState() {
    clearPersistedState(
      this.storage,
      this.config.persistence.storageKey,
      this.locationObj,
      this.historyObj,
    );
    this.customBookings = [];
    this.statusOverrides = Object.create(null);
    this.datasetMode = 'standard';
    this.pageSize = this.config.defaultPageSize;
    this.appointments = this.buildDatasetForMode('standard');
    this._conflictsDirty = true;
    this.updateDatasetButtons();
    this.resetFilters({ skipPersist: true });
    this.syncFilterInputsFromState();
    if (this.refs.persistedBookingsVal) {
      this.refs.persistedBookingsVal.textContent = '0 saved · 0 edits';
    }
    this.announce('Cleared saved URL and local browser state.');
  }

  /**
   * Sends a polite screen-reader announcement via the live region.
   * @param {string} message
   */
  announce(message) {
    if (this.refs.liveRegion && typeof message === 'string') {
      this.refs.liveRegion.textContent = message;
    }
  }

  /**
   * Replaces active appointments payload with upfront validation.
   * @param {unknown} rawAppointments
   * @param {boolean} [shouldRender=true]
   */
  setAppointments(rawAppointments, shouldRender = true) {
    if (!Array.isArray(rawAppointments)) {
      this.appointments = [];
      this.configLoadErrors = [
        ...this.configLoadErrors,
        'Provided appointments payload was not an array; rendered safe empty schedule.',
      ];
    } else {
      this.appointments = rawAppointments;
    }
    this._conflictsDirty = true;
    this.currentPage = 1;
    if (shouldRender && this.isInitialized) {
      return this.applyFiltersAndRender();
    }
    return null;
  }

  /**
   * Switches between standard, large, and empty datasets.
   * @param {'standard' | 'large' | 'empty'} mode
   */
  setDatasetScale(mode) {
    if (mode === 'large') {
      this.datasetMode = 'large';
    } else if (mode === 'empty') {
      this.datasetMode = 'empty';
    } else {
      this.datasetMode = 'standard';
    }
    this.appointments = this.buildDatasetForMode(this.datasetMode);
    this._conflictsDirty = true;
    this.currentPage = 1;
    this.selectedAppointmentId = null;
    this.updateDatasetButtons();
    this.closeDetailDrawer();
    const res = this.applyFiltersAndRender();
    this.announce(
      `Switched to ${this.datasetMode} dataset (${res.filterResult.totalScanned} records).`,
    );
    return res;
  }

  /**
   * Updates filter criteria and immediately executes timed filtering + DOM render + persistence.
   * @param {Record<string, unknown>} partialCriteria
   */
  setFilter(partialCriteria) {
    if (partialCriteria && typeof partialCriteria === 'object') {
      this.criteria = {
        ...this.criteria,
        ...partialCriteria,
      };
    }
    this.currentPage = 1;
    const res = this.applyFiltersAndRender();
    this.announce(
      `Showing ${res.filterResult.matchedCount} of ${res.filterResult.totalScanned} appointments.`,
    );
    return res;
  }

  /**
   * Resets all active filters back to configuration defaults.
   * @param {{ skipPersist?: boolean }} [options]
   */
  resetFilters(options = {}) {
    this.criteria = {
      query: '',
      department: 'all',
      status: 'all',
      appointmentType: 'all',
      urgentOnly: false,
      conflictsOnly: false,
      sortField: this.config.defaultSortField,
      sortDirection: this.config.defaultSortDirection,
    };
    this.currentPage = 1;
    if (this.refs.searchInput) {
      this.refs.searchInput.value = '';
    }
    if (this.refs.typeSelect) {
      this.refs.typeSelect.value = 'all';
    }
    const res = this.applyFiltersAndRender(options);
    this.announce('All schedule filters reset.');
    return res;
  }

  /**
   * Validates and checks for double-booking conflicts upfront before adding an appointment.
   * @param {Record<string, unknown>} rawInput
   * @param {{ allowOverride?: boolean }} [options]
   */
  bookAppointment(rawInput, options = {}) {
    const validation = validateBookingInput(rawInput, this.config);
    if (!validation.valid || !validation.sanitized) {
      return {
        success: false,
        errors: validation.errors,
        conflicts: [],
        appointment: null,
      };
    }

    const s = validation.sanitized;

    const conflictCheck = checkBookingConflict(
      s,
      this.appointments,
      this.config.slotRules,
    );
    if (conflictCheck.hasConflict && !(options && options.allowOverride)) {
      return {
        success: false,
        errors: conflictCheck.conflicts.map((c) => c.message),
        conflicts: conflictCheck.conflicts,
        appointment: null,
      };
    }

    const nextNumber = this.appointments.length + this.customBookings.length + 1;
    const newId = `APT-C${String(nextNumber).padStart(4, '0')}`;
    const newRecord = {
      id: newId,
      mrn: s.mrn,
      patientName: s.patientName,
      age: 34,
      department: s.department,
      doctorName: s.doctorName,
      appointmentType: s.appointmentType,
      status: s.status,
      priority: s.priority,
      timeSlot: s.timeSlot,
      date: s.date,
      room: s.room,
      waitMinutes: s.status === 'Checked In' || s.status === 'Pending' ? 5 : 0,
      notes: s.notes || 'Newly booked clinical appointment',
      _searchIndex: `${s.patientName} ${newId} ${s.mrn} ${s.doctorName} ${s.department} ${s.room} ${s.appointmentType} ${s.priority} ${s.notes}`.toLowerCase(),
    };

    this.customBookings = [
      newRecord,
      ...this.customBookings.slice(0, this.config.persistence.maxSavedBookings - 1),
    ];
    this.appointments = [newRecord, ...this.appointments];
    this._conflictsDirty = true;
    this.currentPage = 1;
    this.applyFiltersAndRender();
    this.announce(`Appointment booked for ${newRecord.patientName} at ${newRecord.timeSlot}.`);
    return {
      success: true,
      errors: [],
      conflicts: [],
      appointment: newRecord,
    };
  }

  /**
   * Updates an existing appointment's status in place and persists override + recomputes conflicts.
   * @param {string} appointmentId
   * @param {string} nextStatus
   */
  updateAppointmentStatus(appointmentId, nextStatus) {
    if (!this.config.statuses.includes(nextStatus)) {
      return false;
    }
    const target = this.appointments.find((item) => item && item.id === appointmentId);
    if (!target) {
      return false;
    }
    target.status = nextStatus;
    if (nextStatus === 'Completed' || nextStatus === 'Cancelled') {
      target.waitMinutes = 0;
    }
    this.statusOverrides[appointmentId] = nextStatus;
    this._conflictsDirty = true;
    this.applyFiltersAndRender();
    if (this.selectedAppointmentId === appointmentId) {
      this.openDetailDrawer(target);
    }
    this.announce(`Updated appointment ${appointmentId} status to ${nextStatus}.`);
    return true;
  }

  /**
   * Runs conflict detection (when dataset mutated) + filterAppointmentsTimed and updates the DOM.
   * @param {{ skipPersist?: boolean }} [options]
   */
  applyFiltersAndRender(options = {}) {
    let conflictResult;
    let conflictElapsedMs = 0;
    if (this._conflictsDirty || !this.lastConflictResult) {
      conflictResult = detectSlotConflictsTimed(
        this.appointments,
        this.config.slotRules,
      );
      this.lastConflictResult = conflictResult;
      this._conflictsDirty = false;
      conflictElapsedMs = conflictResult.conflictMs;
    } else {
      conflictResult = this.lastConflictResult;
    }

    const filterResult = filterAppointmentsTimed(this.appointments, this.criteria, {
      slotRules: this.config.slotRules,
      conflictById: conflictResult.conflictById,
    });
    this.lastFilterResult = filterResult;

    const renderStart = nowMs();

    this.renderBanner([
      ...conflictResult.validationErrors,
      ...filterResult.validationErrors,
    ]);
    this.renderKpis(filterResult, conflictResult);
    this.renderDepartmentList(filterResult);
    this.renderStatusTabs(filterResult);
    this.renderQuickModeToggles(filterResult);
    this.renderSortHeaders();
    this.renderTableRows(filterResult, conflictResult);
    this.renderPagination(filterResult.matchedCount);
    this.renderDepartmentLoad(filterResult);

    const renderMs = Number((nowMs() - renderStart).toFixed(3));
    const totalMs = Number(
      (filterResult.filterMs + conflictElapsedMs + renderMs).toFixed(3),
    );

    this.lastMetrics = {
      filterMs: filterResult.filterMs,
      conflictMs: conflictElapsedMs,
      renderMs,
      totalMs,
      matchedCount: filterResult.matchedCount,
      totalScanned: filterResult.totalScanned,
      urgentCount: filterResult.urgentCount,
      conflictCount: filterResult.conflictCount,
    };

    const budgets = this.config.timingBudgets;
    if (this.refs.kpiTimingVal) {
      this.refs.kpiTimingVal.textContent = `${totalMs.toFixed(2)} ms`;
    }
    if (this.refs.kpiTimingSub) {
      const activeBudget =
        conflictElapsedMs > 0
          ? budgets.coldLoadMaxMs || budgets.totalInteractionMaxMs
          : budgets.totalInteractionMaxMs;
      const overBudget =
        filterResult.filterMs > budgets.filterMaxMs ||
        conflictElapsedMs > budgets.conflictDetectionMaxMs ||
        renderMs > budgets.renderMaxMs ||
        totalMs > activeBudget;
      const detail = `Filter ${filterResult.filterMs.toFixed(2)} · Conflict ${conflictElapsedMs.toFixed(2)} · DOM ${renderMs.toFixed(2)} ms`;
      this.refs.kpiTimingSub.textContent = overBudget
        ? `${detail} (exceeds ${activeBudget} ms budget)`
        : `${detail} (budget <= ${activeBudget} ms)`;
      this.refs.kpiTimingSub.classList.toggle('text-warning', overBudget);
    }

    if (!(options && options.skipPersist)) {
      this.persistState();
    }

    if (this.onRender) {
      this.onRender(this.lastMetrics);
    }

    return {
      filterResult,
      conflictResult,
      renderMs,
      totalMs,
    };
  }

  /**
   * Runs the built-in Vanilla JS ARIA & keyboard accessibility audit on the live DOM.
   */
  runAccessibilityCheck() {
    return auditDashboardAccessibility(this.root);
  }

  /**
   * Helper to create an element cleanly without innerHTML.
   * @param {string} tag
   * @param {string} [className]
   * @param {string} [text]
   */
  el(tag, className, text) {
    const node = this.doc.createElement(tag);
    if (className) {
      node.className = className;
    }
    if (text !== undefined && text !== null) {
      node.textContent = String(text);
    }
    return node;
  }

  /**
   * Builds the static application shell once; subsequent updates mutate targeted regions only.
   */
  buildShell() {
    this.root.textContent = '';

    const appShell = this.el('div', 'dashboard-shell');

    // Keyboard Skip Link
    const skipLink = this.el('a', 'skip-link', 'Skip to schedule table');
    skipLink.setAttribute('href', '#schedule-section');
    appShell.appendChild(skipLink);

    // Polite ARIA Live Region for Screen-Reader Announcements
    const liveRegion = this.el('div', 'sr-only');
    liveRegion.setAttribute('aria-live', 'polite');
    liveRegion.setAttribute('aria-atomic', 'true');
    this.refs.liveRegion = liveRegion;
    appShell.appendChild(liveRegion);

    // 1. Top Bar (3-zone contract: Brand wordmark — 4 nav links — 1 primary CTA)
    const header = this.el('header', 'topbar');
    const brand = this.el('a', 'topbar-brand', 'Meridian Clinical Ops');
    brand.setAttribute('href', '#schedule-section');

    const nav = this.el('nav', 'topbar-nav');
    nav.setAttribute('aria-label', 'Primary sections');
    const navItems = [
      { label: 'Schedule Queue', href: '#schedule-section' },
      { label: 'Department Load', href: '#department-load-section' },
      { label: 'Benchmarks', href: '#benchmarks-section' },
      { label: 'Configuration', href: '#sidebar-config' },
    ];
    for (let i = 0; i < navItems.length; i += 1) {
      const link = this.el('a', 'topbar-link', navItems[i].label);
      link.setAttribute('href', navItems[i].href);
      nav.appendChild(link);
    }

    const headerActions = this.el('div', 'topbar-actions');
    const newBookingBtn = this.el('button', 'btn btn-primary', 'Book Appointment');
    newBookingBtn.type = 'button';
    newBookingBtn.addEventListener('click', (e) => {
      this.openBookingModal(e.currentTarget);
    });
    headerActions.appendChild(newBookingBtn);

    header.appendChild(brand);
    header.appendChild(nav);
    header.appendChild(headerActions);
    appShell.appendChild(header);

    // 2. Workspace Body (Sidebar + Main Viewport)
    const workspace = this.el('div', 'workspace-grid');

    // Sidebar
    const sidebar = this.el('aside', 'sidebar');
    sidebar.setAttribute('aria-label', 'Schedule controls and configuration');

    // Dataset Scale Switcher
    const scaleBlock = this.el('section', 'sidebar-section');
    scaleBlock.appendChild(this.el('h2', 'sidebar-heading', 'Dataset Scale'));
    const scaleGroup = this.el('div', 'scale-switcher');
    scaleGroup.setAttribute('role', 'group');
    scaleGroup.setAttribute('aria-label', 'Dataset scale selector');

    const scales = [
      { key: 'standard', label: `Standard (${this.config.standardDatasetSize})` },
      { key: 'large', label: `Large (${this.config.largeDatasetSize.toLocaleString()})` },
      { key: 'empty', label: 'Empty (0)' },
    ];
    this.refs.scaleButtons = {};
    for (let i = 0; i < scales.length; i += 1) {
      const sc = scales[i];
      const btn = this.el('button', 'scale-btn', sc.label);
      btn.type = 'button';
      btn.dataset.scale = sc.key;
      btn.addEventListener('click', () => this.setDatasetScale(sc.key));
      this.refs.scaleButtons[sc.key] = btn;
      scaleGroup.appendChild(btn);
    }
    scaleBlock.appendChild(scaleGroup);
    sidebar.appendChild(scaleBlock);

    // Department Filter List
    const deptBlock = this.el('section', 'sidebar-section');
    deptBlock.appendChild(this.el('h2', 'sidebar-heading', 'Departments'));
    const deptList = this.el('div', 'dept-list');
    this.refs.deptList = deptList;
    deptBlock.appendChild(deptList);
    sidebar.appendChild(deptBlock);

    // External JSON Config & Persistence Summary
    const configBlock = this.el('section', 'sidebar-section');
    configBlock.id = 'sidebar-config';
    configBlock.appendChild(this.el('h2', 'sidebar-heading', 'Config & Persistence'));
    const configMeta = this.el('dl', 'config-meta');
    const rules = this.config.slotRules;
    const budgets = this.config.timingBudgets;
    const configEntries = [
      ['Source', this.configSource === 'external' ? 'dashboard-config.json' : 'Validated Fallback'],
      ['Filter Mode', this.config.searchDebounceMs === 0 ? 'Instant (0 ms)' : `${this.config.searchDebounceMs} ms debounce`],
      ['Slot Window', `${String(rules.clinicStartHour).padStart(2, '0')}:00–${String(rules.clinicEndHour).padStart(2, '0')}:00 · ${rules.slotIntervalMinutes}m`],
      ['Budgets', `<= ${budgets.totalInteractionMaxMs} ms live · ${budgets.coldLoadMaxMs} ms cold`],
    ];
    for (let i = 0; i < configEntries.length; i += 1) {
      const row = this.el('div', 'config-row');
      row.appendChild(this.el('dt', 'config-dt', configEntries[i][0]));
      row.appendChild(this.el('dd', 'config-dd tabular-nums', configEntries[i][1]));
      configMeta.appendChild(row);
    }

    const savedRow = this.el('div', 'config-row');
    savedRow.appendChild(this.el('dt', 'config-dt', 'Saved State'));
    const savedVal = this.el(
      'dd',
      'config-dd tabular-nums',
      `${this.customBookings.length} saved · ${Object.keys(this.statusOverrides).length} edits`,
    );
    this.refs.persistedBookingsVal = savedVal;
    savedRow.appendChild(savedVal);
    configMeta.appendChild(savedRow);

    configBlock.appendChild(configMeta);

    const clearStateBtn = this.el('button', 'btn btn-secondary btn-sm', 'Clear Saved State');
    clearStateBtn.type = 'button';
    clearStateBtn.addEventListener('click', () => this.clearAllSavedState());
    configBlock.appendChild(clearStateBtn);

    sidebar.appendChild(configBlock);

    workspace.appendChild(sidebar);

    // Main Content Area
    const main = this.el('main', 'main-viewport');
    main.id = 'schedule-section';

    // Non-crashing alert/warning banner
    const banner = this.el('div', 'alert-banner hidden');
    banner.setAttribute('role', 'status');
    this.refs.banner = banner;
    main.appendChild(banner);

    // Page Title Row
    const titleRow = this.el('div', 'page-header');
    const titleLeft = this.el('div', 'page-header-left');
    const h1 = this.el('h1', 'page-title', 'Outpatient Appointment Schedule');
    const subtitle = this.el(
      'p',
      'page-subtitle',
      `${this.config.hospitalName} · Instant filtering, slot conflict detection, URL/local persistence · Press / to search`,
    );
    titleLeft.appendChild(h1);
    titleLeft.appendChild(subtitle);

    const titleRight = this.el('div', 'page-header-actions');
    const exportBtn = this.el('button', 'btn btn-secondary', 'Export CSV');
    exportBtn.type = 'button';
    exportBtn.addEventListener('click', () => this.exportFilteredCsv());
    titleRight.appendChild(exportBtn);

    titleRow.appendChild(titleLeft);
    titleRow.appendChild(titleRight);
    main.appendChild(titleRow);

    // 4-Column KPI Row
    const kpiGrid = this.el('section', 'kpi-grid');
    kpiGrid.setAttribute('aria-label', 'Schedule performance summary');

    const kpiMatched = this.createKpiCard('Matching Queue', '0', 'of 0 total records');
    this.refs.kpiMatchedVal = kpiMatched.valueEl;
    this.refs.kpiMatchedSub = kpiMatched.subEl;

    const kpiUrgent = this.createKpiCard('Urgent Slots', '0', '0 checked in now');
    this.refs.kpiUrgentVal = kpiUrgent.valueEl;
    this.refs.kpiUrgentSub = kpiUrgent.subEl;

    const kpiConflict = this.createKpiCard('Slot Conflicts', '0', 'No double-bookings');
    this.refs.kpiConflictVal = kpiConflict.valueEl;
    this.refs.kpiConflictSub = kpiConflict.subEl;

    const kpiTiming = this.createKpiCard('Execution Timing', '0.00 ms', `Budget <= ${budgets.totalInteractionMaxMs} ms`);
    this.refs.kpiTimingVal = kpiTiming.valueEl;
    this.refs.kpiTimingSub = kpiTiming.subEl;

    kpiGrid.appendChild(kpiMatched.card);
    kpiGrid.appendChild(kpiUrgent.card);
    kpiGrid.appendChild(kpiConflict.card);
    kpiGrid.appendChild(kpiTiming.card);
    main.appendChild(kpiGrid);

    // Filter Toolbar
    const toolbar = this.el('section', 'filter-toolbar');
    toolbar.setAttribute('aria-label', 'Search and status filters');

    const topFilterRow = this.el('div', 'filter-row-top');

    // Search input box
    const searchWrap = this.el('div', 'search-wrap');
    const searchInput = this.el('input', 'search-input');
    searchInput.type = 'search';
    searchInput.placeholder =
      'Instant search by patient name, MRN, appointment ID, physician, or room...';
    searchInput.setAttribute('aria-label', 'Search appointments');
    searchInput.addEventListener('input', (e) => {
      const value = e.target.value;
      if (this.searchTimer) {
        clearTimeout(this.searchTimer);
        this.searchTimer = null;
      }
      if (this.config.searchDebounceMs <= 0) {
        this.setFilter({ query: value });
      } else {
        this.searchTimer = setTimeout(() => {
          this.setFilter({ query: value });
        }, this.config.searchDebounceMs);
      }
    });
    this.refs.searchInput = searchInput;
    searchWrap.appendChild(searchInput);

    // Appointment Type Select
    const typeSelect = this.el('select', 'control-select');
    typeSelect.setAttribute('aria-label', 'Filter by appointment type');
    const allTypeOpt = this.el('option', '', 'All Visit Types');
    allTypeOpt.value = 'all';
    typeSelect.appendChild(allTypeOpt);
    for (let i = 0; i < this.config.appointmentTypes.length; i += 1) {
      const t = this.config.appointmentTypes[i];
      const opt = this.el('option', '', t);
      opt.value = t;
      typeSelect.appendChild(opt);
    }
    typeSelect.addEventListener('change', (e) => {
      this.setFilter({ appointmentType: e.target.value });
    });
    this.refs.typeSelect = typeSelect;

    // Reset Filters Button
    const resetBtn = this.el('button', 'btn btn-ghost', 'Reset Filters');
    resetBtn.type = 'button';
    resetBtn.addEventListener('click', () => this.resetFilters());

    topFilterRow.appendChild(searchWrap);
    topFilterRow.appendChild(typeSelect);
    topFilterRow.appendChild(resetBtn);
    toolbar.appendChild(topFilterRow);

    // Secondary Filter Row: Status Segmented Tabs + Urgent/Conflict Priority Toggles
    const subFilterRow = this.el('div', 'filter-row-bottom');

    const statusBar = this.el('div', 'status-tabs');
    statusBar.setAttribute('role', 'tablist');
    statusBar.setAttribute('aria-label', 'Filter by appointment status');
    this.refs.statusBar = statusBar;
    subFilterRow.appendChild(statusBar);

    const priorityGroup = this.el('div', 'priority-toggles');
    priorityGroup.setAttribute('role', 'group');
    priorityGroup.setAttribute('aria-label', 'Urgent and conflict filters');

    const urgentBtn = this.el('button', 'toggle-filter-btn');
    urgentBtn.type = 'button';
    urgentBtn.setAttribute('aria-pressed', 'false');
    urgentBtn.addEventListener('click', () => {
      this.setFilter({ urgentOnly: !this.criteria.urgentOnly });
    });
    this.refs.urgentToggleBtn = urgentBtn;

    const conflictBtn = this.el('button', 'toggle-filter-btn');
    conflictBtn.type = 'button';
    conflictBtn.setAttribute('aria-pressed', 'false');
    conflictBtn.addEventListener('click', () => {
      this.setFilter({ conflictsOnly: !this.criteria.conflictsOnly });
    });
    this.refs.conflictToggleBtn = conflictBtn;

    priorityGroup.appendChild(urgentBtn);
    priorityGroup.appendChild(conflictBtn);
    subFilterRow.appendChild(priorityGroup);

    toolbar.appendChild(subFilterRow);
    main.appendChild(toolbar);

    // Data Table Container
    const tableCard = this.el('section', 'table-surface');
    const tableScroll = this.el('div', 'table-scroll');
    const table = this.el('table', 'schedule-table');
    table.setAttribute('aria-label', 'Hospital appointments queue');

    const thead = this.el('thead');
    const headerRow = this.el('tr');
    const columns = [
      { key: 'timeSlot', label: 'Time', sortable: true, align: 'left' },
      { key: 'patientName', label: 'Patient / MRN', sortable: true, align: 'left' },
      { key: 'department', label: 'Department', sortable: true, align: 'left' },
      { key: 'doctorName', label: 'Physician', sortable: true, align: 'left' },
      { key: 'appointmentType', label: 'Visit Type', sortable: false, align: 'left' },
      { key: 'room', label: 'Room', sortable: false, align: 'left' },
      { key: 'status', label: 'Status', sortable: true, align: 'left' },
      { key: 'waitMinutes', label: 'Wait', sortable: true, align: 'right' },
      { key: 'actions', label: 'Details', sortable: false, align: 'right' },
    ];

    this.refs.sortButtons = {};
    this.refs.sortHeaders = {};
    for (let i = 0; i < columns.length; i += 1) {
      const col = columns[i];
      const th = this.el('th', col.align === 'right' ? 'th-right' : 'th-left');
      th.setAttribute('scope', 'col');
      if (col.sortable) {
        th.setAttribute('aria-sort', 'none');
        const btn = this.el('button', 'sort-btn', col.label);
        btn.type = 'button';
        btn.dataset.sortField = col.key;
        btn.setAttribute('aria-label', `Sort by ${col.label}`);
        btn.addEventListener('click', () => this.toggleSort(col.key));
        this.refs.sortButtons[col.key] = btn;
        this.refs.sortHeaders[col.key] = th;
        th.appendChild(btn);
      } else {
        th.textContent = col.label;
      }
      headerRow.appendChild(th);
    }
    thead.appendChild(headerRow);
    table.appendChild(thead);

    const tbody = this.el('tbody');
    this.refs.tbody = tbody;
    table.appendChild(tbody);
    tableScroll.appendChild(table);
    tableCard.appendChild(tableScroll);

    // Empty State Container
    const emptyState = this.el('div', 'empty-state hidden');
    this.refs.emptyState = emptyState;
    tableCard.appendChild(emptyState);

    // Pagination Footer
    const pagination = this.el('div', 'pagination-bar');
    const pageInfo = this.el('span', 'pagination-info tabular-nums', 'Showing 0 results');
    this.refs.pageInfo = pageInfo;

    const pageControls = this.el('div', 'pagination-controls');
    const pageSizeSelect = this.el('select', 'control-select control-select-sm');
    pageSizeSelect.setAttribute('aria-label', 'Rows per page');
    const sizeChoices = [15, 25, 50, 100].filter((n) => n <= this.config.maxPageSize);
    if (!sizeChoices.includes(this.pageSize)) {
      sizeChoices.push(this.pageSize);
      sizeChoices.sort((a, b) => a - b);
    }
    for (let i = 0; i < sizeChoices.length; i += 1) {
      const n = sizeChoices[i];
      const opt = this.el('option', '', `${n} / page`);
      opt.value = String(n);
      if (n === this.pageSize) {
        opt.selected = true;
      }
      pageSizeSelect.appendChild(opt);
    }
    pageSizeSelect.addEventListener('change', (e) => {
      const next = Number.parseInt(e.target.value, 10);
      if (Number.isInteger(next) && next > 0) {
        this.pageSize = Math.min(next, this.config.maxPageSize);
        this.currentPage = 1;
        this.applyFiltersAndRender();
      }
    });
    this.refs.pageSizeSelect = pageSizeSelect;

    const prevBtn = this.el('button', 'btn btn-secondary btn-sm', 'Previous');
    prevBtn.type = 'button';
    prevBtn.addEventListener('click', () => {
      if (this.currentPage > 1) {
        this.currentPage -= 1;
        this.applyFiltersAndRender();
      }
    });
    this.refs.prevBtn = prevBtn;

    const pageIndicator = this.el('span', 'page-indicator tabular-nums', 'Page 1 of 1');
    this.refs.pageIndicator = pageIndicator;

    const nextBtn = this.el('button', 'btn btn-secondary btn-sm', 'Next');
    nextBtn.type = 'button';
    nextBtn.addEventListener('click', () => {
      const totalPages = Math.max(
        1,
        Math.ceil((this.lastFilterResult?.matchedCount || 0) / this.pageSize),
      );
      if (this.currentPage < totalPages) {
        this.currentPage += 1;
        this.applyFiltersAndRender();
      }
    });
    this.refs.nextBtn = nextBtn;

    pageControls.appendChild(pageSizeSelect);
    pageControls.appendChild(prevBtn);
    pageControls.appendChild(pageIndicator);
    pageControls.appendChild(nextBtn);

    pagination.appendChild(pageInfo);
    pagination.appendChild(pageControls);
    tableCard.appendChild(pagination);

    main.appendChild(tableCard);

    // Department Load & Live Benchmark Split Section
    const analyticsGrid = this.el('div', 'analytics-grid');

    const loadPanel = this.el('section', 'surface-panel');
    loadPanel.id = 'department-load-section';
    loadPanel.appendChild(this.el('h2', 'panel-title', 'Department Queue Distribution'));
    loadPanel.appendChild(
      this.el(
        'p',
        'panel-subtitle',
        'Live breakdown of appointments across clinical departments under current search, status, urgent, and conflict filters.',
      ),
    );
    const deptBars = this.el('div', 'dept-bars');
    this.refs.deptBars = deptBars;
    loadPanel.appendChild(deptBars);

    const benchPanel = this.el('section', 'surface-panel');
    benchPanel.id = 'benchmarks-section';
    const benchHead = this.el('div', 'panel-header-row');
    const benchText = this.el('div');
    benchText.appendChild(this.el('h2', 'panel-title', 'Browser Execution Benchmark'));
    benchText.appendChild(
      this.el(
        'p',
        'panel-subtitle',
        `Verify filter (<= ${budgets.filterMaxMs} ms) and conflict scan (<= ${budgets.conflictDetectionMaxMs} ms) budgets.`,
      ),
    );
    const runBenchBtn = this.el('button', 'btn btn-secondary btn-sm', 'Run Suite');
    runBenchBtn.type = 'button';
    runBenchBtn.addEventListener('click', () => this.runBrowserBenchmarkSuite());
    benchHead.appendChild(benchText);
    benchHead.appendChild(runBenchBtn);
    benchPanel.appendChild(benchHead);

    const benchTableWrap = this.el('div', 'bench-results');
    this.refs.benchResults = benchTableWrap;
    benchTableWrap.appendChild(
      this.el(
        'p',
        'bench-hint',
        'Click "Run Suite" to measure live browser millisecond timings for 0, 180, and 10,000 appointment records.',
      ),
    );
    benchPanel.appendChild(benchTableWrap);

    analyticsGrid.appendChild(loadPanel);
    analyticsGrid.appendChild(benchPanel);
    main.appendChild(analyticsGrid);

    workspace.appendChild(main);
    appShell.appendChild(workspace);

    // Detail Drawer (accessible dialog)
    const detailOverlay = this.el('div', 'drawer-backdrop hidden');
    detailOverlay.addEventListener('click', (e) => {
      if (e.target === detailOverlay) {
        this.closeDetailDrawer();
      }
    });
    const drawer = this.el('aside', 'detail-drawer');
    drawer.setAttribute('role', 'dialog');
    drawer.setAttribute('aria-modal', 'true');
    drawer.setAttribute('aria-label', 'Appointment details');
    this.refs.detailOverlay = detailOverlay;
    this.refs.drawer = drawer;
    detailOverlay.appendChild(drawer);
    appShell.appendChild(detailOverlay);

    // Booking Modal (accessible dialog)
    const modalBackdrop = this.el('div', 'modal-backdrop hidden');
    modalBackdrop.addEventListener('click', (e) => {
      if (e.target === modalBackdrop) {
        this.closeBookingModal();
      }
    });
    const modal = this.el('div', 'modal-card');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-labelledby', 'booking-modal-title');
    this.refs.modalBackdrop = modalBackdrop;
    this.refs.modal = modal;
    this.buildBookingModalContent(modal);
    modalBackdrop.appendChild(modal);
    appShell.appendChild(modalBackdrop);

    this.root.appendChild(appShell);
    this.updateDatasetButtons();
    if (this.doc && typeof this.doc.addEventListener === 'function') {
      this.doc.addEventListener('keydown', this._onKeyDown);
    }
  }

  /**
   * Builds a single KPI card element.
   */
  createKpiCard(label, initialValue, subText) {
    const card = this.el('div', 'kpi-card');
    const labelEl = this.el('span', 'kpi-label', label);
    const valueEl = this.el('strong', 'kpi-value tabular-nums', initialValue);
    const subEl = this.el('span', 'kpi-sub', subText);
    card.appendChild(labelEl);
    card.appendChild(valueEl);
    card.appendChild(subEl);
    return { card, valueEl, subEl };
  }

  /**
   * Updates active visual state of dataset scale buttons.
   */
  updateDatasetButtons() {
    if (!this.refs.scaleButtons) return;
    const keys = Object.keys(this.refs.scaleButtons);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const btn = this.refs.scaleButtons[key];
      if (key === this.datasetMode) {
        btn.classList.add('is-active');
        btn.setAttribute('aria-pressed', 'true');
      } else {
        btn.classList.remove('is-active');
        btn.setAttribute('aria-pressed', 'false');
      }
    }
  }

  /**
   * Toggles sorting column and direction.
   * @param {string} field
   */
  toggleSort(field) {
    if (this.criteria.sortField === field) {
      this.criteria.sortDirection =
        this.criteria.sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.criteria.sortField = field;
      this.criteria.sortDirection = 'asc';
    }
    this.currentPage = 1;
    this.applyFiltersAndRender();
    this.announce(
      `Sorted appointments by ${field} ${this.criteria.sortDirection === 'asc' ? 'ascending' : 'descending'}.`,
    );
  }

  /**
   * Renders non-crashing config/validation warning banner when issues exist.
   * @param {string[]} filterErrors
   */
  renderBanner(filterErrors) {
    const banner = this.refs.banner;
    if (!banner) return;

    const messages = [...this.configLoadErrors, ...(filterErrors || [])];
    if (messages.length === 0) {
      banner.classList.add('hidden');
      banner.textContent = '';
      return;
    }

    banner.textContent = '';
    banner.classList.remove('hidden');

    const title = this.el(
      'strong',
      'alert-title',
      'Input / Configuration Validation Notice: ',
    );
    const text = this.el('span', 'alert-text', messages.slice(0, 3).join(' · '));
    const dismiss = this.el('button', 'alert-dismiss', 'Dismiss');
    dismiss.type = 'button';
    dismiss.addEventListener('click', () => {
      this.configLoadErrors = [];
      banner.classList.add('hidden');
    });

    const content = this.el('div', 'alert-content');
    content.appendChild(title);
    content.appendChild(text);
    banner.appendChild(content);
    banner.appendChild(dismiss);
  }

  /**
   * Updates KPI cards with matched count, urgent slots, slot conflicts, and timing budgets.
   */
  renderKpis(filterResult, conflictResult) {
    if (this.refs.kpiMatchedVal) {
      this.refs.kpiMatchedVal.textContent = filterResult.matchedCount.toLocaleString();
    }
    if (this.refs.kpiMatchedSub) {
      this.refs.kpiMatchedSub.textContent = `of ${filterResult.totalScanned.toLocaleString()} valid records`;
    }

    const checkedInCount = filterResult.statusCounts['Checked In'] || 0;
    if (this.refs.kpiUrgentVal) {
      this.refs.kpiUrgentVal.textContent = filterResult.urgentCount.toLocaleString();
    }
    if (this.refs.kpiUrgentSub) {
      this.refs.kpiUrgentSub.textContent = `${checkedInCount.toLocaleString()} checked in now`;
    }

    if (this.refs.kpiConflictVal) {
      this.refs.kpiConflictVal.textContent = conflictResult.conflictCount.toLocaleString();
      this.refs.kpiConflictVal.classList.toggle(
        'text-conflict',
        conflictResult.conflictCount > 0,
      );
    }
    if (this.refs.kpiConflictSub) {
      this.refs.kpiConflictSub.textContent =
        conflictResult.conflictCount > 0
          ? `${conflictResult.doctorConflictCount} doctor · ${conflictResult.roomConflictCount} room overlaps`
          : 'Zero active double-bookings';
    }
  }

  /**
   * Updates Urgent Slots and Slot Conflicts interactive filter toggle buttons.
   */
  renderQuickModeToggles(filterResult) {
    const urgentBtn = this.refs.urgentToggleBtn;
    if (urgentBtn) {
      urgentBtn.textContent = '';
      urgentBtn.appendChild(this.el('span', '', 'Urgent Slots'));
      urgentBtn.appendChild(
        this.el('span', 'status-tab-count tabular-nums', filterResult.urgentCount.toLocaleString()),
      );
      urgentBtn.classList.toggle('is-active', this.criteria.urgentOnly);
      urgentBtn.setAttribute('aria-pressed', this.criteria.urgentOnly ? 'true' : 'false');
    }

    const conflictBtn = this.refs.conflictToggleBtn;
    if (conflictBtn) {
      conflictBtn.textContent = '';
      conflictBtn.appendChild(this.el('span', '', 'Slot Conflicts'));
      conflictBtn.appendChild(
        this.el(
          'span',
          'status-tab-count tabular-nums',
          filterResult.conflictCount.toLocaleString(),
        ),
      );
      conflictBtn.classList.toggle('is-active', this.criteria.conflictsOnly);
      conflictBtn.classList.toggle('is-warning', filterResult.conflictCount > 0);
      conflictBtn.setAttribute(
        'aria-pressed',
        this.criteria.conflictsOnly ? 'true' : 'false',
      );
    }
  }

  /**
   * Renders sidebar department filter buttons with live counts.
   */
  renderDepartmentList(filterResult) {
    const container = this.refs.deptList;
    if (!container) return;

    const frag = this.doc.createDocumentFragment();
    let totalAcrossDepts = 0;
    const depts = this.config.departments;
    for (let i = 0; i < depts.length; i += 1) {
      totalAcrossDepts += filterResult.departmentCounts[depts[i]] || 0;
    }

    const allBtn = this.el(
      'button',
      `dept-btn ${this.criteria.department === 'all' ? 'is-active' : ''}`,
    );
    allBtn.type = 'button';
    allBtn.setAttribute('aria-pressed', this.criteria.department === 'all' ? 'true' : 'false');
    allBtn.appendChild(this.el('span', 'dept-name', 'All Departments'));
    allBtn.appendChild(
      this.el('span', 'dept-count tabular-nums', totalAcrossDepts.toLocaleString()),
    );
    allBtn.addEventListener('click', () => this.setFilter({ department: 'all' }));
    frag.appendChild(allBtn);

    for (let i = 0; i < depts.length; i += 1) {
      const dept = depts[i];
      const count = filterResult.departmentCounts[dept] || 0;
      const isActive = this.criteria.department.toLowerCase() === dept.toLowerCase();
      const btn = this.el('button', `dept-btn ${isActive ? 'is-active' : ''}`);
      btn.type = 'button';
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      btn.appendChild(this.el('span', 'dept-name', dept));
      btn.appendChild(this.el('span', 'dept-count tabular-nums', count.toLocaleString()));
      btn.addEventListener('click', () => this.setFilter({ department: dept }));
      frag.appendChild(btn);
    }

    container.textContent = '';
    container.appendChild(frag);
  }

  /**
   * Renders interactive status segmented filter tabs.
   */
  renderStatusTabs(filterResult) {
    const container = this.refs.statusBar;
    if (!container) return;

    const frag = this.doc.createDocumentFragment();
    const statuses = this.config.statuses;
    let totalCount = 0;
    for (let i = 0; i < statuses.length; i += 1) {
      totalCount += filterResult.statusCounts[statuses[i]] || 0;
    }

    const tabs = [{ key: 'all', label: 'All', count: totalCount }];
    for (let i = 0; i < statuses.length; i += 1) {
      const s = statuses[i];
      tabs.push({
        key: s,
        label: s,
        count: filterResult.statusCounts[s] || 0,
      });
    }

    for (let i = 0; i < tabs.length; i += 1) {
      const tab = tabs[i];
      const isActive = this.criteria.status.toLowerCase() === tab.key.toLowerCase();
      const btn = this.el('button', `status-tab ${isActive ? 'is-active' : ''}`);
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      btn.appendChild(this.el('span', '', tab.label));
      btn.appendChild(
        this.el('span', 'status-tab-count tabular-nums', tab.count.toLocaleString()),
      );
      btn.addEventListener('click', () => this.setFilter({ status: tab.key }));
      frag.appendChild(btn);
    }

    container.textContent = '';
    container.appendChild(frag);
  }

  /**
   * Updates sort direction markers and ARIA aria-sort attributes on table headers.
   */
  renderSortHeaders() {
    if (!this.refs.sortButtons) return;
    const keys = Object.keys(this.refs.sortButtons);
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      const btn = this.refs.sortButtons[key];
      const th = this.refs.sortHeaders ? this.refs.sortHeaders[key] : null;
      const baseLabel = btn.textContent.replace(/ [↑↓]$/, '');
      if (this.criteria.sortField === key) {
        const arrow = this.criteria.sortDirection === 'asc' ? '↑' : '↓';
        btn.textContent = `${baseLabel} ${arrow}`;
        btn.classList.add('is-sorted');
        if (th) {
          th.setAttribute(
            'aria-sort',
            this.criteria.sortDirection === 'asc' ? 'ascending' : 'descending',
          );
        }
      } else {
        btn.textContent = baseLabel;
        btn.classList.remove('is-sorted');
        if (th) {
          th.setAttribute('aria-sort', 'none');
        }
      }
    }
  }

  /**
   * Renders paginated table rows using a single DocumentFragment reflow.
   */
  renderTableRows(filterResult, conflictResult) {
    const tbody = this.refs.tbody;
    const emptyState = this.refs.emptyState;
    if (!tbody || !emptyState) return;

    const results = filterResult.results;
    if (results.length === 0) {
      tbody.textContent = '';
      this.renderEmptyState(emptyState);
      emptyState.classList.remove('hidden');
      return;
    }

    emptyState.classList.add('hidden');
    emptyState.textContent = '';

    const totalPages = Math.max(1, Math.ceil(results.length / this.pageSize));
    if (this.currentPage > totalPages) {
      this.currentPage = totalPages;
    }

    const startIdx = (this.currentPage - 1) * this.pageSize;
    const endIdx = Math.min(results.length, startIdx + this.pageSize);
    const frag = this.doc.createDocumentFragment();
    const conflictMap = conflictResult ? conflictResult.conflictById : filterResult.conflictById;

    for (let i = startIdx; i < endIdx; i += 1) {
      const item = results[i];
      const conflictInfo = item.id && conflictMap ? conflictMap[item.id] : null;
      const urgent = isUrgentAppointment(item, this.config.slotRules);

      const tr = this.el('tr', 'schedule-row');
      tr.tabIndex = 0;
      tr.setAttribute(
        'aria-label',
        `${item.timeSlot} ${item.patientName}, ${item.department}, ${item.status}${urgent ? ', Urgent' : ''}${conflictInfo ? ', Slot Conflict' : ''}`,
      );
      tr.addEventListener('click', (e) => this.openDetailDrawer(item, e.currentTarget));
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          this.openDetailDrawer(item, e.currentTarget);
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const rows = tbody.children;
          const idx = Array.prototype.indexOf.call(rows, tr);
          const nextIdx = e.key === 'ArrowDown' ? idx + 1 : idx - 1;
          if (nextIdx >= 0 && nextIdx < rows.length && typeof rows[nextIdx].focus === 'function') {
            rows[nextIdx].focus();
          }
        }
      });

      const tdTime = this.el('td', 'cell-mono tabular-nums', item.timeSlot);
      tr.appendChild(tdTime);

      const tdPatient = this.el('td', 'cell-patient');
      tdPatient.appendChild(this.el('div', 'patient-name', item.patientName));

      const metaLine = this.el('div', 'patient-meta tabular-nums');
      metaLine.appendChild(
        this.el('span', '', `${item.id} · ${item.mrn || 'MRN-000000'}`),
      );
      if (urgent) {
        metaLine.appendChild(this.el('span', 'meta-sep', ' · '));
        metaLine.appendChild(this.el('span', 'meta-urgent', 'Urgent'));
      }
      if (conflictInfo) {
        metaLine.appendChild(this.el('span', 'meta-sep', ' · '));
        metaLine.appendChild(this.el('span', 'meta-conflict', 'Slot Conflict'));
      }
      tdPatient.appendChild(metaLine);
      tr.appendChild(tdPatient);

      tr.appendChild(this.el('td', '', item.department));
      tr.appendChild(this.el('td', '', item.doctorName));
      tr.appendChild(this.el('td', 'cell-muted', item.appointmentType || 'Consultation'));
      tr.appendChild(this.el('td', 'cell-mono tabular-nums', item.room || 'TBD'));

      const statusClass = STATUS_CLASS_MAP[item.status] || 'status-default';
      tr.appendChild(this.el('td', `cell-status ${statusClass}`, item.status));

      const waitText =
        typeof item.waitMinutes === 'number' && item.waitMinutes > 0
          ? `${item.waitMinutes}m`
          : '—';
      tr.appendChild(this.el('td', 'cell-right cell-mono tabular-nums', waitText));

      const tdAction = this.el('td', 'cell-right');
      const inspectBtn = this.el('button', 'btn-inline', 'Inspect');
      inspectBtn.type = 'button';
      inspectBtn.setAttribute('aria-label', `Inspect appointment ${item.id} for ${item.patientName}`);
      inspectBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.openDetailDrawer(item, e.currentTarget);
      });
      tdAction.appendChild(inspectBtn);
      tr.appendChild(tdAction);

      frag.appendChild(tr);
    }

    tbody.textContent = '';
    tbody.appendChild(frag);
  }

  /**
   * Renders contextual empty state with actionable recovery buttons.
   */
  renderEmptyState(container) {
    container.textContent = '';
    const hasRecords = this.appointments.length > 0;
    const heading = this.el(
      'h3',
      'empty-title',
      hasRecords
        ? 'No appointments match your active filters'
        : 'The appointment schedule is currently empty',
    );
    const body = this.el(
      'p',
      'empty-body',
      hasRecords
        ? 'Try clearing your search query, urgent/conflict filter toggles, or status tabs.'
        : 'Book a new clinical appointment or switch back to the standard 180-record schedule.',
    );

    const actions = this.el('div', 'empty-actions');
    if (hasRecords) {
      const resetBtn = this.el('button', 'btn btn-primary btn-sm', 'Reset All Filters');
      resetBtn.type = 'button';
      resetBtn.addEventListener('click', () => this.resetFilters());
      actions.appendChild(resetBtn);
    } else {
      const bookBtn = this.el('button', 'btn btn-primary btn-sm', 'Book First Appointment');
      bookBtn.type = 'button';
      bookBtn.addEventListener('click', (e) => this.openBookingModal(e.currentTarget));
      const loadBtn = this.el(
        'button',
        'btn btn-secondary btn-sm',
        `Load Standard (${this.config.standardDatasetSize})`,
      );
      loadBtn.type = 'button';
      loadBtn.addEventListener('click', () => this.setDatasetScale('standard'));
      actions.appendChild(bookBtn);
      actions.appendChild(loadBtn);
    }

    container.appendChild(heading);
    container.appendChild(body);
    container.appendChild(actions);
  }

  /**
   * Updates pagination bar info and disabled states.
   */
  renderPagination(matchedCount) {
    const totalPages = Math.max(1, Math.ceil(matchedCount / this.pageSize));
    const start = matchedCount === 0 ? 0 : (this.currentPage - 1) * this.pageSize + 1;
    const end = Math.min(matchedCount, this.currentPage * this.pageSize);

    if (this.refs.pageInfo) {
      this.refs.pageInfo.textContent =
        matchedCount === 0
          ? 'Showing 0 results'
          : `Showing ${start.toLocaleString()}–${end.toLocaleString()} of ${matchedCount.toLocaleString()} appointments`;
    }
    if (this.refs.pageIndicator) {
      this.refs.pageIndicator.textContent = `Page ${this.currentPage.toLocaleString()} of ${totalPages.toLocaleString()}`;
    }
    if (this.refs.prevBtn) {
      this.refs.prevBtn.disabled = this.currentPage <= 1;
    }
    if (this.refs.nextBtn) {
      this.refs.nextBtn.disabled = this.currentPage >= totalPages;
    }
  }

  /**
   * Renders clean CSS bar breakdown of queue load by department.
   */
  renderDepartmentLoad(filterResult) {
    const container = this.refs.deptBars;
    if (!container) return;

    const depts = this.config.departments;
    let maxVal = 1;
    for (let i = 0; i < depts.length; i += 1) {
      const v = filterResult.departmentCounts[depts[i]] || 0;
      if (v > maxVal) maxVal = v;
    }

    const frag = this.doc.createDocumentFragment();
    for (let i = 0; i < depts.length; i += 1) {
      const dept = depts[i];
      const count = filterResult.departmentCounts[dept] || 0;
      const pct = Math.round((count / maxVal) * 100);

      const row = this.el('div', 'dept-bar-row');
      const labelLine = this.el('div', 'dept-bar-labels');
      labelLine.appendChild(this.el('span', 'dept-bar-name', dept));
      labelLine.appendChild(
        this.el('span', 'dept-bar-val tabular-nums', count.toLocaleString()),
      );

      const track = this.el('div', 'dept-bar-track');
      const fill = this.el('div', 'dept-bar-fill');
      fill.style.width = `${pct}%`;
      track.appendChild(fill);

      row.appendChild(labelLine);
      row.appendChild(track);
      frag.appendChild(row);
    }

    container.textContent = '';
    container.appendChild(frag);
  }

  /**
   * Opens the slide-over detail drawer and moves focus cleanly inside.
   */
  openDetailDrawer(appointment, triggerEl = null) {
    if (!this.refs.drawer || !this.refs.detailOverlay) return;
    if (triggerEl) {
      this.lastDrawerTrigger = triggerEl;
    } else if (!this.lastDrawerTrigger && this.doc.activeElement) {
      this.lastDrawerTrigger = this.doc.activeElement;
    }
    this.selectedAppointmentId = appointment.id;

    const drawer = this.refs.drawer;
    drawer.textContent = '';
    drawer.setAttribute('aria-labelledby', 'drawer-patient-title');

    const head = this.el('div', 'drawer-head');
    const titleWrap = this.el('div');
    const titleEl = this.el('h2', 'drawer-title', appointment.patientName);
    titleEl.id = 'drawer-patient-title';
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(
      this.el(
        'p',
        'drawer-sub tabular-nums',
        `${appointment.id} · ${appointment.mrn} · Age ${appointment.age || '—'}`,
      ),
    );
    const closeBtn = this.el('button', 'btn btn-ghost btn-sm', 'Close');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close appointment details');
    closeBtn.addEventListener('click', () => this.closeDetailDrawer());
    head.appendChild(titleWrap);
    head.appendChild(closeBtn);
    drawer.appendChild(head);

    const conflictMap = this.lastConflictResult ? this.lastConflictResult.conflictById : null;
    const conflictInfo =
      appointment.id && conflictMap ? conflictMap[appointment.id] : null;
    if (conflictInfo) {
      const conflictBox = this.el('div', 'drawer-conflict-alert');
      conflictBox.setAttribute('role', 'alert');
      conflictBox.appendChild(
        this.el('strong', 'drawer-conflict-title', `Slot Conflict Detected: ${conflictInfo.summary}`),
      );
      const peersText =
        conflictInfo.peerIds.length > 0
          ? conflictInfo.peerIds.slice(0, 5).join(', ')
          : 'adjacent slot';
      conflictBox.appendChild(
        this.el(
          'p',
          'drawer-conflict-body tabular-nums',
          `Colliding appointment(s): ${peersText}. Update status to Cancelled or reassign slot to resolve.`,
        ),
      );
      drawer.appendChild(conflictBox);
    }

    const urgent = isUrgentAppointment(appointment, this.config.slotRules);
    const details = this.el('dl', 'drawer-dl');
    const rows = [
      ['Department', appointment.department],
      ['Attending Physician', appointment.doctorName],
      ['Scheduled Time', `${appointment.date || '2026-12-11'} · ${appointment.timeSlot}`],
      ['Visit Type', appointment.appointmentType || 'Consultation'],
      ['Slot Priority', urgent ? 'Urgent Slot' : appointment.priority || 'Routine'],
      ['Assigned Room', appointment.room || 'TBD'],
      ['Current Status', appointment.status],
      ['Clinical Notes', appointment.notes || 'No notes recorded'],
    ];
    for (let i = 0; i < rows.length; i += 1) {
      const item = this.el('div', 'drawer-row');
      item.appendChild(this.el('dt', 'drawer-dt', rows[i][0]));
      item.appendChild(this.el('dd', 'drawer-dd', rows[i][1]));
      details.appendChild(item);
    }
    drawer.appendChild(details);

    const statusSection = this.el('div', 'drawer-status-actions');
    statusSection.appendChild(this.el('h3', 'drawer-section-label', 'Update Queue Status'));
    const btnRow = this.el('div', 'drawer-status-grid');
    for (let i = 0; i < this.config.statuses.length; i += 1) {
      const st = this.config.statuses[i];
      const isCurrent = appointment.status === st;
      const btn = this.el(
        'button',
        `btn btn-sm ${isCurrent ? 'btn-primary' : 'btn-secondary'}`,
        st,
      );
      btn.type = 'button';
      btn.disabled = isCurrent;
      btn.addEventListener('click', () =>
        this.updateAppointmentStatus(appointment.id, st),
      );
      btnRow.appendChild(btn);
    }
    statusSection.appendChild(btnRow);
    drawer.appendChild(statusSection);

    this.refs.detailOverlay.classList.remove('hidden');
    if (typeof closeBtn.focus === 'function') {
      closeBtn.focus();
    }
  }

  closeDetailDrawer() {
    if (this.refs.detailOverlay) {
      this.refs.detailOverlay.classList.add('hidden');
    }
    this.selectedAppointmentId = null;
    if (this.lastDrawerTrigger && typeof this.lastDrawerTrigger.focus === 'function') {
      this.lastDrawerTrigger.focus();
    }
    this.lastDrawerTrigger = null;
  }

  /**
   * Constructs the Appointment Booking Modal DOM once.
   */
  buildBookingModalContent(modal) {
    modal.textContent = '';
    const head = this.el('div', 'modal-head');
    const title = this.el('h2', 'modal-title', 'Book New Appointment');
    title.id = 'booking-modal-title';
    const closeBtn = this.el('button', 'btn btn-ghost btn-sm', 'Cancel');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close booking modal');
    closeBtn.addEventListener('click', () => this.closeBookingModal());
    head.appendChild(title);
    head.appendChild(closeBtn);
    modal.appendChild(head);

    const errorBox = this.el('div', 'form-errors hidden');
    errorBox.setAttribute('role', 'alert');
    this.refs.bookingErrors = errorBox;
    modal.appendChild(errorBox);

    const form = this.el('form', 'booking-form');
    form.noValidate = true;

    const addField = (labelText, name, inputEl) => {
      const wrap = this.el('label', 'form-field');
      wrap.appendChild(this.el('span', 'form-label', labelText));
      inputEl.name = name;
      wrap.appendChild(inputEl);
      form.appendChild(wrap);
      return inputEl;
    };

    const patientInput = this.el('input', 'form-input');
    patientInput.type = 'text';
    patientInput.placeholder = 'e.g., Clara Henderson';
    patientInput.required = true;
    addField('Patient Full Name', 'patientName', patientInput);

    const mrnInput = this.el('input', 'form-input');
    mrnInput.type = 'text';
    mrnInput.placeholder = 'Optional (e.g., MRN-512044)';
    addField('Medical Record Number (MRN)', 'mrn', mrnInput);

    const deptSelect = this.el('select', 'form-input');
    for (let i = 0; i < this.config.departments.length; i += 1) {
      const d = this.config.departments[i];
      deptSelect.appendChild(this.el('option', '', d));
    }
    addField('Clinical Department', 'department', deptSelect);

    const doctorInput = this.el('input', 'form-input');
    doctorInput.type = 'text';
    doctorInput.placeholder = 'e.g., Dr. Maya Lin';
    doctorInput.required = true;
    addField('Attending Physician', 'doctorName', doctorInput);

    const twoCol = this.el('div', 'form-row-2');
    const timeWrap = this.el('label', 'form-field');
    timeWrap.appendChild(this.el('span', 'form-label', 'Time Slot (24h HH:MM)'));
    const timeInput = this.el('input', 'form-input');
    timeInput.type = 'text';
    timeInput.name = 'timeSlot';
    timeInput.value = '10:30';
    timeWrap.appendChild(timeInput);

    const roomWrap = this.el('label', 'form-field');
    roomWrap.appendChild(this.el('span', 'form-label', 'Room'));
    const roomInput = this.el('input', 'form-input');
    roomInput.type = 'text';
    roomInput.name = 'room';
    roomInput.placeholder = 'e.g., C-204';
    roomWrap.appendChild(roomInput);

    twoCol.appendChild(timeWrap);
    twoCol.appendChild(roomWrap);
    form.appendChild(twoCol);

    const typePriorityRow = this.el('div', 'form-row-2');
    const typeWrap = this.el('label', 'form-field');
    typeWrap.appendChild(this.el('span', 'form-label', 'Visit Type'));
    const typeSelect = this.el('select', 'form-input');
    typeSelect.name = 'appointmentType';
    for (let i = 0; i < this.config.appointmentTypes.length; i += 1) {
      const t = this.config.appointmentTypes[i];
      typeSelect.appendChild(this.el('option', '', t));
    }
    typeWrap.appendChild(typeSelect);

    const priorityWrap = this.el('label', 'form-field');
    priorityWrap.appendChild(this.el('span', 'form-label', 'Priority'));
    const prioritySelect = this.el('select', 'form-input');
    prioritySelect.name = 'priority';
    prioritySelect.appendChild(this.el('option', '', 'Routine'));
    prioritySelect.appendChild(this.el('option', '', 'Urgent'));
    priorityWrap.appendChild(prioritySelect);

    typePriorityRow.appendChild(typeWrap);
    typePriorityRow.appendChild(priorityWrap);
    form.appendChild(typePriorityRow);

    const notesInput = this.el('textarea', 'form-input form-textarea');
    notesInput.rows = 2;
    notesInput.placeholder = 'Reason for visit or triage notes...';
    addField('Clinical Notes', 'notes', notesInput);

    const footer = this.el('div', 'modal-foot');
    const cancelBtn = this.el('button', 'btn btn-secondary', 'Cancel');
    cancelBtn.type = 'button';
    cancelBtn.addEventListener('click', () => this.closeBookingModal());
    const submitBtn = this.el('button', 'btn btn-primary', 'Confirm Booking');
    submitBtn.type = 'submit';
    footer.appendChild(cancelBtn);
    footer.appendChild(submitBtn);
    form.appendChild(footer);

    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const result = this.bookAppointment({
        patientName: patientInput.value,
        mrn: mrnInput.value,
        department: deptSelect.value,
        doctorName: doctorInput.value,
        timeSlot: timeInput.value,
        room: roomInput.value,
        appointmentType: typeSelect.value,
        priority: prioritySelect.value,
        notes: notesInput.value,
      });

      if (!result.success) {
        errorBox.textContent = result.errors.join(' ');
        errorBox.classList.remove('hidden');
        patientInput.setAttribute('aria-invalid', 'true');
        this.announce(`Booking validation error: ${result.errors[0]}`);
        return;
      }

      patientInput.removeAttribute('aria-invalid');
      errorBox.classList.add('hidden');
      errorBox.textContent = '';
      form.reset();
      timeInput.value = '10:30';
      this.closeBookingModal();
    });

    this.refs.bookingForm = form;
    this.refs.bookingFirstInput = patientInput;
    modal.appendChild(form);
  }

  openBookingModal(triggerEl = null) {
    if (!this.refs.modalBackdrop) return;
    if (triggerEl) {
      this.lastModalTrigger = triggerEl;
    } else if (this.doc.activeElement) {
      this.lastModalTrigger = this.doc.activeElement;
    }
    if (this.refs.bookingErrors) {
      this.refs.bookingErrors.classList.add('hidden');
      this.refs.bookingErrors.textContent = '';
    }
    this.refs.modalBackdrop.classList.remove('hidden');
    if (this.refs.bookingFirstInput && typeof this.refs.bookingFirstInput.focus === 'function') {
      this.refs.bookingFirstInput.focus();
    }
  }

  closeBookingModal() {
    if (this.refs.modalBackdrop) {
      this.refs.modalBackdrop.classList.add('hidden');
    }
    if (this.lastModalTrigger && typeof this.lastModalTrigger.focus === 'function') {
      this.lastModalTrigger.focus();
    }
    this.lastModalTrigger = null;
  }

  /**
   * Executes live browser timing benchmarks across Empty (0), Standard (180), and Large (10,000) datasets.
   */
  runBrowserBenchmarkSuite() {
    const container = this.refs.benchResults;
    if (!container) return [];

    const cases = [
      { label: 'Empty (0)', count: 0, criteria: { query: 'Cardiology' } },
      {
        label: `Standard (${this.config.standardDatasetSize})`,
        count: this.config.standardDatasetSize,
        criteria: { query: 'dr', department: 'Cardiology', status: 'Confirmed' },
      },
      {
        label: `Large (${this.config.largeDatasetSize.toLocaleString()})`,
        count: this.config.largeDatasetSize,
        criteria: { query: 'lin', urgentOnly: true },
      },
    ];

    const table = this.el('table', 'bench-table');
    const thead = this.el('thead');
    const hRow = this.el('tr');
    hRow.appendChild(this.el('th', '', 'Scenario'));
    hRow.appendChild(this.el('th', 'th-right', 'Matched'));
    hRow.appendChild(this.el('th', 'th-right', 'Conflict (ms)'));
    hRow.appendChild(this.el('th', 'th-right', 'Filter (ms)'));
    hRow.appendChild(this.el('th', 'th-right', 'Budget'));
    thead.appendChild(hRow);
    table.appendChild(thead);

    const tbody = this.el('tbody');
    const measurements = [];
    const budgets = this.config.timingBudgets;

    for (let i = 0; i < cases.length; i += 1) {
      const c = cases[i];
      const data = generateAppointmentsDataset(c.count, this.config);
      const conflictRes = detectSlotConflictsTimed(data, this.config.slotRules);
      const res = filterAppointmentsTimed(data, c.criteria, {
        slotRules: this.config.slotRules,
        conflictById: conflictRes.conflictById,
      });
      const withinBudget =
        conflictRes.conflictMs <= budgets.conflictDetectionMaxMs &&
        res.filterMs <= budgets.filterMaxMs;

      measurements.push({
        label: c.label,
        records: c.count,
        matched: res.matchedCount,
        conflictMs: conflictRes.conflictMs,
        filterMs: res.filterMs,
        withinBudget,
      });

      const tr = this.el('tr');
      tr.appendChild(this.el('td', '', c.label));
      tr.appendChild(
        this.el('td', 'cell-right tabular-nums', res.matchedCount.toLocaleString()),
      );
      tr.appendChild(
        this.el(
          'td',
          'cell-right cell-mono tabular-nums',
          `${conflictRes.conflictMs.toFixed(3)} ms`,
        ),
      );
      tr.appendChild(
        this.el('td', 'cell-right cell-mono tabular-nums', `${res.filterMs.toFixed(3)} ms`),
      );
      tr.appendChild(
        this.el(
          'td',
          `cell-right ${withinBudget ? 'status-confirmed' : 'status-cancelled'}`,
          withinBudget ? 'Within Budget' : 'Over Budget',
        ),
      );
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    container.textContent = '';
    container.appendChild(table);
    return measurements;
  }

  /**
   * Exports currently filtered appointments as a clean CSV download.
   */
  exportFilteredCsv() {
    const rows = this.lastFilterResult ? this.lastFilterResult.results : [];
    const conflictMap = this.lastConflictResult ? this.lastConflictResult.conflictById : {};
    const headers = [
      'ID',
      'MRN',
      'Patient',
      'Department',
      'Physician',
      'Visit Type',
      'Priority',
      'Time Slot',
      'Room',
      'Status',
      'Wait Minutes',
      'Slot Conflict',
    ];

    const lines = [headers.join(',')];
    for (let i = 0; i < rows.length; i += 1) {
      const r = rows[i];
      const conflictInfo = r.id && conflictMap[r.id] ? conflictMap[r.id].summary : 'None';
      lines.push(
        [
          escapeCsvCell(r.id),
          escapeCsvCell(r.mrn),
          escapeCsvCell(r.patientName),
          escapeCsvCell(r.department),
          escapeCsvCell(r.doctorName),
          escapeCsvCell(r.appointmentType),
          escapeCsvCell(isUrgentAppointment(r, this.config.slotRules) ? 'Urgent' : 'Routine'),
          escapeCsvCell(r.timeSlot),
          escapeCsvCell(r.room),
          escapeCsvCell(r.status),
          escapeCsvCell(r.waitMinutes),
          escapeCsvCell(conflictInfo),
        ].join(','),
      );
    }

    if (typeof Blob === 'undefined' || typeof URL === 'undefined') {
      return lines.join('\n');
    }

    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = this.el('a');
    link.href = url;
    link.download = `hospital-appointments-${this.datasetMode}.csv`;
    this.doc.body.appendChild(link);
    link.click();
    this.doc.body.removeChild(link);
    URL.revokeObjectURL(url);
    this.announce(`Exported ${rows.length} appointments to CSV.`);
    return lines.join('\n');
  }

  destroy() {
    if (this.searchTimer) {
      clearTimeout(this.searchTimer);
      this.searchTimer = null;
    }
    if (this.doc && typeof this.doc.removeEventListener === 'function') {
      this.doc.removeEventListener('keydown', this._onKeyDown);
    }
    this.root.textContent = '';
    this.isInitialized = false;
  }
}
