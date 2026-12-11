import {
  DEFAULT_DASHBOARD_CONFIG,
  DEFAULT_PERSISTENCE_CONFIG,
  isPlainObject,
  VALID_SORT_FIELDS,
  validateAppointmentRecord,
  validateFilterCriteria,
} from './validation.js';

const VALID_SCALES = ['standard', 'large', 'empty'];

/**
 * Finds a canonical matching string in an allowed list (case-insensitive).
 * @param {string} raw
 * @param {readonly string[]} allowed
 * @returns {string | null}
 */
function matchCanonical(raw, allowed) {
  const lower = raw.trim().toLowerCase();
  if (lower === 'all') return 'all';
  for (let i = 0; i < allowed.length; i += 1) {
    if (allowed[i].toLowerCase() === lower) {
      return allowed[i];
    }
  }
  return null;
}

/**
 * Parses and validates URL query parameters into safe filter/view overrides.
 * Never throws on malformed query strings or wrong types.
 *
 * @param {unknown} searchString
 * @param {typeof DEFAULT_DASHBOARD_CONFIG} [config]
 */
export function readUrlState(searchString, config = DEFAULT_DASHBOARD_CONFIG) {
  const errors = [];
  const state = {};
  let hasParams = false;

  if (searchString === undefined || searchString === null || searchString === '') {
    return { hasParams: false, state, errors };
  }

  if (typeof searchString !== 'string') {
    errors.push('Invalid URL search string: expected a string.');
    return { hasParams: false, state, errors };
  }

  try {
    const params = new URLSearchParams(searchString.startsWith('?') ? searchString : `?${searchString}`);

    if (params.has('q')) {
      hasParams = true;
      state.query = (params.get('q') || '').slice(0, 200).trim();
    }

    if (params.has('dept')) {
      hasParams = true;
      const rawDept = params.get('dept') || '';
      const matched = matchCanonical(rawDept, config.departments);
      if (matched) {
        state.department = matched;
      } else {
        errors.push(`Ignored invalid URL department "${rawDept}".`);
      }
    }

    if (params.has('status')) {
      hasParams = true;
      const rawStatus = params.get('status') || '';
      const matched = matchCanonical(rawStatus, config.statuses);
      if (matched) {
        state.status = matched;
      } else {
        errors.push(`Ignored invalid URL status "${rawStatus}".`);
      }
    }

    if (params.has('type')) {
      hasParams = true;
      const rawType = params.get('type') || '';
      const matched = matchCanonical(rawType, config.appointmentTypes);
      if (matched) {
        state.appointmentType = matched;
      } else {
        errors.push(`Ignored invalid URL appointmentType "${rawType}".`);
      }
    }

    if (params.has('urgent')) {
      hasParams = true;
      const v = (params.get('urgent') || '').trim().toLowerCase();
      if (v === '1' || v === 'true') state.urgentOnly = true;
      else if (v === '0' || v === 'false') state.urgentOnly = false;
      else errors.push(`Ignored invalid URL urgent flag "${v}".`);
    }

    if (params.has('conflicts')) {
      hasParams = true;
      const v = (params.get('conflicts') || '').trim().toLowerCase();
      if (v === '1' || v === 'true') state.conflictsOnly = true;
      else if (v === '0' || v === 'false') state.conflictsOnly = false;
      else errors.push(`Ignored invalid URL conflicts flag "${v}".`);
    }

    if (params.has('sort')) {
      hasParams = true;
      const rawSort = (params.get('sort') || '').trim();
      if (VALID_SORT_FIELDS.includes(rawSort)) {
        state.sortField = rawSort;
      } else {
        errors.push(`Ignored invalid URL sort field "${rawSort}".`);
      }
    }

    if (params.has('dir')) {
      hasParams = true;
      const rawDir = (params.get('dir') || '').trim().toLowerCase();
      if (rawDir === 'asc' || rawDir === 'desc') {
        state.sortDirection = rawDir;
      } else {
        errors.push(`Ignored invalid URL sort direction "${rawDir}".`);
      }
    }

    if (params.has('scale')) {
      hasParams = true;
      const rawScale = (params.get('scale') || '').trim().toLowerCase();
      if (VALID_SCALES.includes(rawScale)) {
        state.datasetMode = rawScale;
      } else {
        errors.push(`Ignored invalid URL dataset scale "${rawScale}".`);
      }
    }

    if (params.has('page')) {
      hasParams = true;
      const parsedPage = Number.parseInt(params.get('page') || '', 10);
      if (Number.isInteger(parsedPage) && parsedPage >= 1 && parsedPage <= 100000) {
        state.currentPage = parsedPage;
      } else {
        errors.push('Ignored invalid URL page number.');
      }
    }

    if (params.has('ps')) {
      hasParams = true;
      const parsedSize = Number.parseInt(params.get('ps') || '', 10);
      if (
        Number.isInteger(parsedSize) &&
        parsedSize >= 1 &&
        parsedSize <= config.maxPageSize
      ) {
        state.pageSize = parsedSize;
      } else {
        errors.push(`Ignored invalid URL pageSize (must be 1..${config.maxPageSize}).`);
      }
    }
  } catch (err) {
    errors.push(
      `Failed to parse URL query parameters: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return { hasParams, state, errors };
}

/**
 * Writes non-default dashboard filter and view state into the browser URL safely.
 */
export function writeUrlState(
  viewState,
  config = DEFAULT_DASHBOARD_CONFIG,
  locationObj = typeof window !== 'undefined' ? window.location : null,
  historyObj = typeof window !== 'undefined' ? window.history : null,
) {
  if (
    !config?.persistence?.syncUrl ||
    !locationObj ||
    !historyObj ||
    typeof historyObj.replaceState !== 'function' ||
    !isPlainObject(viewState)
  ) {
    return false;
  }

  try {
    const params = new URLSearchParams();
    const criteria = viewState.criteria || {};

    if (typeof criteria.query === 'string' && criteria.query.trim().length > 0) {
      params.set('q', criteria.query.trim());
    }
    if (criteria.department && criteria.department !== 'all') {
      params.set('dept', criteria.department);
    }
    if (criteria.status && criteria.status !== 'all') {
      params.set('status', criteria.status);
    }
    if (criteria.appointmentType && criteria.appointmentType !== 'all') {
      params.set('type', criteria.appointmentType);
    }
    if (criteria.urgentOnly === true) {
      params.set('urgent', '1');
    }
    if (criteria.conflictsOnly === true) {
      params.set('conflicts', '1');
    }
    if (criteria.sortField && criteria.sortField !== config.defaultSortField) {
      params.set('sort', criteria.sortField);
    }
    if (criteria.sortDirection && criteria.sortDirection !== config.defaultSortDirection) {
      params.set('dir', criteria.sortDirection);
    }
    if (viewState.datasetMode && viewState.datasetMode !== 'standard') {
      params.set('scale', viewState.datasetMode);
    }
    if (typeof viewState.currentPage === 'number' && viewState.currentPage > 1) {
      params.set('page', String(viewState.currentPage));
    }
    if (
      typeof viewState.pageSize === 'number' &&
      viewState.pageSize !== config.defaultPageSize
    ) {
      params.set('ps', String(viewState.pageSize));
    }

    const queryStr = params.toString();
    const base = `${locationObj.pathname || '/'}`;
    const hash = locationObj.hash || '';
    const nextUrl = queryStr ? `${base}?${queryStr}${hash}` : `${base}${hash}`;
    historyObj.replaceState(null, '', nextUrl);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads and validates persisted dashboard state from localStorage safely.
 * Never throws on corrupt JSON, wrong types, or blocked storage.
 *
 * @param {Storage | null | undefined} storage
 * @param {string} [storageKey]
 * @param {typeof DEFAULT_DASHBOARD_CONFIG} [config]
 */
export function readLocalState(
  storage,
  storageKey = DEFAULT_PERSISTENCE_CONFIG.storageKey,
  config = DEFAULT_DASHBOARD_CONFIG,
) {
  const emptyResult = {
    valid: true,
    found: false,
    errors: [],
    state: {
      criteria: null,
      datasetMode: null,
      pageSize: null,
      customBookings: [],
      statusOverrides: Object.create(null),
    },
  };

  if (!storage || typeof storage.getItem !== 'function') {
    return emptyResult;
  }

  let rawText = null;
  try {
    rawText = storage.getItem(storageKey);
  } catch (err) {
    return {
      ...emptyResult,
      valid: false,
      errors: [
        `localStorage read failed: ${err instanceof Error ? err.message : String(err)}`,
      ],
    };
  }

  if (rawText === null || rawText === undefined || rawText === '') {
    return emptyResult;
  }

  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return {
      ...emptyResult,
      valid: false,
      errors: ['Corrupt JSON found in localStorage; ignored saved state safely.'],
    };
  }

  if (!isPlainObject(parsed)) {
    return {
      ...emptyResult,
      valid: false,
      errors: ['Saved localStorage payload was not a JSON object; ignored safely.'],
    };
  }

  const errors = [];
  let criteria = null;
  if (parsed.criteria !== undefined) {
    const check = validateFilterCriteria(parsed.criteria);
    if (!check.valid) {
      errors.push(...check.errors);
    }
    if (!check.criteriaInvalidObject) {
      criteria = check.normalized;
    }
  }

  const datasetMode =
    typeof parsed.datasetMode === 'string' && VALID_SCALES.includes(parsed.datasetMode)
      ? parsed.datasetMode
      : null;

  const pageSize =
    typeof parsed.pageSize === 'number' &&
    Number.isInteger(parsed.pageSize) &&
    parsed.pageSize >= 1 &&
    parsed.pageSize <= config.maxPageSize
      ? parsed.pageSize
      : null;

  const customBookings = [];
  if (Array.isArray(parsed.customBookings)) {
    const limit = config?.persistence?.maxSavedBookings || 500;
    for (let i = 0; i < parsed.customBookings.length && customBookings.length < limit; i += 1) {
      const rec = parsed.customBookings[i];
      const check = validateAppointmentRecord(rec, i);
      if (check.valid) {
        customBookings.push(rec);
      } else {
        errors.push(`Skipped invalid saved booking at index ${i}.`);
      }
    }
  } else if (parsed.customBookings !== undefined) {
    errors.push('Saved customBookings was not an array; ignored.');
  }

  const statusOverrides = Object.create(null);
  if (isPlainObject(parsed.statusOverrides)) {
    const keys = Object.keys(parsed.statusOverrides);
    for (let i = 0; i < keys.length; i += 1) {
      const id = keys[i];
      const st = parsed.statusOverrides[id];
      if (typeof st === 'string' && config.statuses.includes(st)) {
        statusOverrides[id] = st;
      }
    }
  } else if (parsed.statusOverrides !== undefined) {
    errors.push('Saved statusOverrides was not a plain object; ignored.');
  }

  return {
    valid: errors.length === 0,
    found: true,
    errors,
    state: {
      criteria,
      datasetMode,
      pageSize,
      customBookings,
      statusOverrides,
    },
  };
}

/**
 * Persists dashboard state to localStorage safely without throwing on quota or privacy errors.
 */
export function writeLocalState(
  storage,
  storageKey = DEFAULT_PERSISTENCE_CONFIG.storageKey,
  payload = {},
  config = DEFAULT_DASHBOARD_CONFIG,
) {
  if (
    !config?.persistence?.syncLocalStorage ||
    !storage ||
    typeof storage.setItem !== 'function' ||
    !isPlainObject(payload)
  ) {
    return { ok: false, error: null };
  }

  try {
    const maxBookings = config?.persistence?.maxSavedBookings || 500;
    const safeBookings = Array.isArray(payload.customBookings)
      ? payload.customBookings.slice(0, maxBookings)
      : [];
    const safePayload = {
      version: 1,
      criteria: payload.criteria || {},
      datasetMode: payload.datasetMode || 'standard',
      pageSize: payload.pageSize || config.defaultPageSize,
      customBookings: safeBookings,
      statusOverrides: isPlainObject(payload.statusOverrides)
        ? payload.statusOverrides
        : {},
    };
    storage.setItem(storageKey, JSON.stringify(safePayload));
    return { ok: true, error: null };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Clears localStorage persistence and resets URL query parameters cleanly.
 */
export function clearPersistedState(
  storage,
  storageKey = DEFAULT_PERSISTENCE_CONFIG.storageKey,
  locationObj = typeof window !== 'undefined' ? window.location : null,
  historyObj = typeof window !== 'undefined' ? window.history : null,
) {
  try {
    if (storage && typeof storage.removeItem === 'function') {
      storage.removeItem(storageKey);
    }
  } catch {
    // Ignore storage lock errors
  }

  try {
    if (locationObj && historyObj && typeof historyObj.replaceState === 'function') {
      const cleanUrl = `${locationObj.pathname || '/'}${locationObj.hash || ''}`;
      historyObj.replaceState(null, '', cleanUrl);
    }
  } catch {
    // Ignore history security errors
  }
}
