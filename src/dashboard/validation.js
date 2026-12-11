/**
 * Upfront input and configuration validation utilities.
 * Zero external dependencies; never throws uncaught errors on malformed payloads.
 */

export const VALID_SORT_FIELDS = Object.freeze([
  'timeSlot',
  'patientName',
  'department',
  'doctorName',
  'status',
  'waitMinutes',
]);

export const DEFAULT_TIMING_BUDGETS = Object.freeze({
  filterMaxMs: 10,
  renderMaxMs: 15,
  conflictDetectionMaxMs: 25,
  totalInteractionMaxMs: 25,
  coldLoadMaxMs: 45,
});

export const DEFAULT_PERSISTENCE_CONFIG = Object.freeze({
  storageKey: 'mrmc_hospital_dashboard_v1',
  syncUrl: true,
  syncLocalStorage: true,
  maxSavedBookings: 500,
});

export const DEFAULT_SLOT_RULES = Object.freeze({
  slotIntervalMinutes: 15,
  clinicStartHour: 8,
  clinicEndHour: 19,
  maxBookingsPerDoctorSlot: 1,
  maxBookingsPerRoomSlot: 1,
  allowSamePatientDoubleBooking: false,
  inactiveStatuses: Object.freeze(['Cancelled', 'Completed']),
  urgentDepartments: Object.freeze(['Emergency Triage']),
  urgentAppointmentTypes: Object.freeze(['Urgent Triage', 'Surgical Pre-Op']),
  urgentWaitThresholdMinutes: 20,
});

export const DEFAULT_DASHBOARD_CONFIG = Object.freeze({
  hospitalName: 'Meridian Regional Medical Center',
  facilityCode: 'MRMC-OPS',
  defaultPageSize: 25,
  maxPageSize: 100,
  searchDebounceMs: 0,
  standardDatasetSize: 180,
  largeDatasetSize: 10000,
  slowFilterWarningMs: 10,
  slowRenderWarningMs: 15,
  defaultSortField: 'timeSlot',
  defaultSortDirection: 'asc',
  timingBudgets: DEFAULT_TIMING_BUDGETS,
  persistence: DEFAULT_PERSISTENCE_CONFIG,
  slotRules: DEFAULT_SLOT_RULES,
  departments: Object.freeze([
    'Cardiology',
    'Neurology',
    'Orthopedics',
    'Pediatrics',
    'Oncology',
    'Dermatology',
    'General Medicine',
    'Emergency Triage',
  ]),
  statuses: Object.freeze([
    'Confirmed',
    'Checked In',
    'Pending',
    'Completed',
    'Cancelled',
  ]),
  appointmentTypes: Object.freeze([
    'Initial Consultation',
    'Follow-Up',
    'Diagnostic Lab',
    'Surgical Pre-Op',
    'Urgent Triage',
    'Telehealth',
  ]),
});

/**
 * Checks whether a value is a non-null plain object (excluding arrays).
 * @param {unknown} value
 * @returns {boolean}
 */
export function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validates an array of non-empty strings.
 * @param {unknown} value
 * @param {string} fieldName
 * @param {readonly string[]} fallback
 * @param {string[]} errors
 * @param {boolean} [allowEmpty=false]
 * @returns {string[]}
 */
function validateStringArray(value, fieldName, fallback, errors, allowEmpty = false) {
  if (!Array.isArray(value) || (!allowEmpty && value.length === 0)) {
    errors.push(
      `Config "${fieldName}" must be ${allowEmpty ? 'an array' : 'a non-empty array'} of strings.`,
    );
    return [...fallback];
  }
  const cleaned = [];
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== 'string' || item.trim().length === 0) {
      errors.push(`Config "${fieldName}[${i}]" must be a non-empty string.`);
    } else {
      const trimmed = item.trim();
      if (!cleaned.includes(trimmed)) {
        cleaned.push(trimmed);
      }
    }
  }
  if (!allowEmpty && cleaned.length === 0) {
    errors.push(`Config "${fieldName}" contained no valid strings; using fallback.`);
    return [...fallback];
  }
  return cleaned;
}

/**
 * Validates externalized timingBudgets object.
 * @param {unknown} rawBudgets
 * @param {number} legacyFilterMs
 * @param {number} legacyRenderMs
 * @param {string[]} errors
 */
function validateTimingBudgets(rawBudgets, legacyFilterMs, legacyRenderMs, errors) {
  if (rawBudgets === undefined) {
    return {
      filterMaxMs: legacyFilterMs,
      renderMaxMs: legacyRenderMs,
      conflictDetectionMaxMs: DEFAULT_TIMING_BUDGETS.conflictDetectionMaxMs,
      totalInteractionMaxMs: Math.max(
        DEFAULT_TIMING_BUDGETS.totalInteractionMaxMs,
        legacyFilterMs + legacyRenderMs,
      ),
      coldLoadMaxMs: DEFAULT_TIMING_BUDGETS.coldLoadMaxMs,
    };
  }

  if (!isPlainObject(rawBudgets)) {
    errors.push('Config "timingBudgets" must be a plain object.');
    return { ...DEFAULT_TIMING_BUDGETS };
  }

  const readBudget = (key, fallback) => {
    const v = rawBudgets[key];
    if (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= 10000) {
      return v;
    }
    errors.push(`Config "timingBudgets.${key}" must be a positive number <= 10000.`);
    return fallback;
  };

  return {
    filterMaxMs: readBudget('filterMaxMs', legacyFilterMs),
    renderMaxMs: readBudget('renderMaxMs', legacyRenderMs),
    conflictDetectionMaxMs: readBudget(
      'conflictDetectionMaxMs',
      DEFAULT_TIMING_BUDGETS.conflictDetectionMaxMs,
    ),
    totalInteractionMaxMs: readBudget(
      'totalInteractionMaxMs',
      DEFAULT_TIMING_BUDGETS.totalInteractionMaxMs,
    ),
    coldLoadMaxMs: readBudget(
      'coldLoadMaxMs',
      DEFAULT_TIMING_BUDGETS.coldLoadMaxMs,
    ),
  };
}

/**
 * Validates externalized URL and localStorage persistence settings.
 * @param {unknown} rawPersistence
 * @param {string[]} errors
 */
function validatePersistenceConfig(rawPersistence, errors) {
  if (rawPersistence === undefined) {
    return { ...DEFAULT_PERSISTENCE_CONFIG };
  }
  if (!isPlainObject(rawPersistence)) {
    errors.push('Config "persistence" must be a plain object.');
    return { ...DEFAULT_PERSISTENCE_CONFIG };
  }

  const storageKey =
    typeof rawPersistence.storageKey === 'string' &&
    rawPersistence.storageKey.trim().length > 0
      ? rawPersistence.storageKey.trim()
      : (errors.push('Config "persistence.storageKey" must be a non-empty string.'),
        DEFAULT_PERSISTENCE_CONFIG.storageKey);

  const syncUrl =
    typeof rawPersistence.syncUrl === 'boolean'
      ? rawPersistence.syncUrl
      : (errors.push('Config "persistence.syncUrl" must be a boolean.'),
        DEFAULT_PERSISTENCE_CONFIG.syncUrl);

  const syncLocalStorage =
    typeof rawPersistence.syncLocalStorage === 'boolean'
      ? rawPersistence.syncLocalStorage
      : (errors.push('Config "persistence.syncLocalStorage" must be a boolean.'),
        DEFAULT_PERSISTENCE_CONFIG.syncLocalStorage);

  let maxSavedBookings = DEFAULT_PERSISTENCE_CONFIG.maxSavedBookings;
  if (
    typeof rawPersistence.maxSavedBookings === 'number' &&
    Number.isInteger(rawPersistence.maxSavedBookings) &&
    rawPersistence.maxSavedBookings >= 10 &&
    rawPersistence.maxSavedBookings <= 5000
  ) {
    maxSavedBookings = rawPersistence.maxSavedBookings;
  } else {
    errors.push('Config "persistence.maxSavedBookings" must be an integer between 10 and 5000.');
  }

  return {
    storageKey,
    syncUrl,
    syncLocalStorage,
    maxSavedBookings,
  };
}

/**
 * Validates externalized slotRules object.
 * @param {unknown} rawRules
 * @param {string[]} errors
 */
function validateSlotRules(rawRules, errors) {
  if (rawRules === undefined) {
    return {
      ...DEFAULT_SLOT_RULES,
      inactiveStatuses: [...DEFAULT_SLOT_RULES.inactiveStatuses],
      urgentDepartments: [...DEFAULT_SLOT_RULES.urgentDepartments],
      urgentAppointmentTypes: [...DEFAULT_SLOT_RULES.urgentAppointmentTypes],
    };
  }

  if (!isPlainObject(rawRules)) {
    errors.push('Config "slotRules" must be a plain object.');
    return {
      ...DEFAULT_SLOT_RULES,
      inactiveStatuses: [...DEFAULT_SLOT_RULES.inactiveStatuses],
      urgentDepartments: [...DEFAULT_SLOT_RULES.urgentDepartments],
      urgentAppointmentTypes: [...DEFAULT_SLOT_RULES.urgentAppointmentTypes],
    };
  }

  let slotIntervalMinutes = DEFAULT_SLOT_RULES.slotIntervalMinutes;
  if (
    typeof rawRules.slotIntervalMinutes === 'number' &&
    Number.isInteger(rawRules.slotIntervalMinutes) &&
    rawRules.slotIntervalMinutes >= 5 &&
    rawRules.slotIntervalMinutes <= 60
  ) {
    slotIntervalMinutes = rawRules.slotIntervalMinutes;
  } else {
    errors.push('Config "slotRules.slotIntervalMinutes" must be an integer between 5 and 60.');
  }

  let clinicStartHour = DEFAULT_SLOT_RULES.clinicStartHour;
  if (
    typeof rawRules.clinicStartHour === 'number' &&
    Number.isInteger(rawRules.clinicStartHour) &&
    rawRules.clinicStartHour >= 0 &&
    rawRules.clinicStartHour <= 22
  ) {
    clinicStartHour = rawRules.clinicStartHour;
  } else {
    errors.push('Config "slotRules.clinicStartHour" must be an integer between 0 and 22.');
  }

  let clinicEndHour = DEFAULT_SLOT_RULES.clinicEndHour;
  if (
    typeof rawRules.clinicEndHour === 'number' &&
    Number.isInteger(rawRules.clinicEndHour) &&
    rawRules.clinicEndHour > clinicStartHour &&
    rawRules.clinicEndHour <= 24
  ) {
    clinicEndHour = rawRules.clinicEndHour;
  } else {
    errors.push(
      `Config "slotRules.clinicEndHour" must be an integer between ${clinicStartHour + 1} and 24.`,
    );
    clinicEndHour = Math.max(clinicStartHour + 1, DEFAULT_SLOT_RULES.clinicEndHour);
  }

  let maxBookingsPerDoctorSlot = DEFAULT_SLOT_RULES.maxBookingsPerDoctorSlot;
  if (
    typeof rawRules.maxBookingsPerDoctorSlot === 'number' &&
    Number.isInteger(rawRules.maxBookingsPerDoctorSlot) &&
    rawRules.maxBookingsPerDoctorSlot >= 1 &&
    rawRules.maxBookingsPerDoctorSlot <= 10
  ) {
    maxBookingsPerDoctorSlot = rawRules.maxBookingsPerDoctorSlot;
  } else {
    errors.push(
      'Config "slotRules.maxBookingsPerDoctorSlot" must be an integer between 1 and 10.',
    );
  }

  let maxBookingsPerRoomSlot = DEFAULT_SLOT_RULES.maxBookingsPerRoomSlot;
  if (
    typeof rawRules.maxBookingsPerRoomSlot === 'number' &&
    Number.isInteger(rawRules.maxBookingsPerRoomSlot) &&
    rawRules.maxBookingsPerRoomSlot >= 1 &&
    rawRules.maxBookingsPerRoomSlot <= 10
  ) {
    maxBookingsPerRoomSlot = rawRules.maxBookingsPerRoomSlot;
  } else {
    errors.push(
      'Config "slotRules.maxBookingsPerRoomSlot" must be an integer between 1 and 10.',
    );
  }

  let allowSamePatientDoubleBooking = DEFAULT_SLOT_RULES.allowSamePatientDoubleBooking;
  if (typeof rawRules.allowSamePatientDoubleBooking === 'boolean') {
    allowSamePatientDoubleBooking = rawRules.allowSamePatientDoubleBooking;
  } else {
    errors.push('Config "slotRules.allowSamePatientDoubleBooking" must be a boolean.');
  }

  let urgentWaitThresholdMinutes = DEFAULT_SLOT_RULES.urgentWaitThresholdMinutes;
  if (
    typeof rawRules.urgentWaitThresholdMinutes === 'number' &&
    Number.isFinite(rawRules.urgentWaitThresholdMinutes) &&
    rawRules.urgentWaitThresholdMinutes >= 0 &&
    rawRules.urgentWaitThresholdMinutes <= 240
  ) {
    urgentWaitThresholdMinutes = rawRules.urgentWaitThresholdMinutes;
  } else {
    errors.push(
      'Config "slotRules.urgentWaitThresholdMinutes" must be a number between 0 and 240.',
    );
  }

  const inactiveStatuses = validateStringArray(
    rawRules.inactiveStatuses,
    'slotRules.inactiveStatuses',
    DEFAULT_SLOT_RULES.inactiveStatuses,
    errors,
    true,
  );
  const urgentDepartments = validateStringArray(
    rawRules.urgentDepartments,
    'slotRules.urgentDepartments',
    DEFAULT_SLOT_RULES.urgentDepartments,
    errors,
    true,
  );
  const urgentAppointmentTypes = validateStringArray(
    rawRules.urgentAppointmentTypes,
    'slotRules.urgentAppointmentTypes',
    DEFAULT_SLOT_RULES.urgentAppointmentTypes,
    errors,
    true,
  );

  return {
    slotIntervalMinutes,
    clinicStartHour,
    clinicEndHour,
    maxBookingsPerDoctorSlot,
    maxBookingsPerRoomSlot,
    allowSamePatientDoubleBooking,
    inactiveStatuses,
    urgentDepartments,
    urgentAppointmentTypes,
    urgentWaitThresholdMinutes,
  };
}

/**
 * Validates and normalizes the externalized dashboard configuration JSON.
 * Never throws; returns validated config with safe fallback defaults and error messages.
 *
 * @param {unknown} rawConfig
 */
export function validateDashboardConfig(rawConfig) {
  const errors = [];

  if (!isPlainObject(rawConfig)) {
    errors.push('Dashboard config must be a JSON object.');
    return {
      valid: false,
      errors,
      config: {
        ...DEFAULT_DASHBOARD_CONFIG,
        timingBudgets: { ...DEFAULT_TIMING_BUDGETS },
        persistence: { ...DEFAULT_PERSISTENCE_CONFIG },
        slotRules: {
          ...DEFAULT_SLOT_RULES,
          inactiveStatuses: [...DEFAULT_SLOT_RULES.inactiveStatuses],
          urgentDepartments: [...DEFAULT_SLOT_RULES.urgentDepartments],
          urgentAppointmentTypes: [...DEFAULT_SLOT_RULES.urgentAppointmentTypes],
        },
        departments: [...DEFAULT_DASHBOARD_CONFIG.departments],
        statuses: [...DEFAULT_DASHBOARD_CONFIG.statuses],
        appointmentTypes: [...DEFAULT_DASHBOARD_CONFIG.appointmentTypes],
      },
    };
  }

  const hospitalName =
    typeof rawConfig.hospitalName === 'string' && rawConfig.hospitalName.trim().length > 0
      ? rawConfig.hospitalName.trim()
      : (errors.push('Config "hospitalName" must be a non-empty string.'),
        DEFAULT_DASHBOARD_CONFIG.hospitalName);

  const facilityCode =
    typeof rawConfig.facilityCode === 'string' && rawConfig.facilityCode.trim().length > 0
      ? rawConfig.facilityCode.trim()
      : (errors.push('Config "facilityCode" must be a non-empty string.'),
        DEFAULT_DASHBOARD_CONFIG.facilityCode);

  let maxPageSize = DEFAULT_DASHBOARD_CONFIG.maxPageSize;
  if (
    typeof rawConfig.maxPageSize === 'number' &&
    Number.isInteger(rawConfig.maxPageSize) &&
    rawConfig.maxPageSize >= 10 &&
    rawConfig.maxPageSize <= 500
  ) {
    maxPageSize = rawConfig.maxPageSize;
  } else {
    errors.push('Config "maxPageSize" must be an integer between 10 and 500.');
  }

  let defaultPageSize = DEFAULT_DASHBOARD_CONFIG.defaultPageSize;
  if (
    typeof rawConfig.defaultPageSize === 'number' &&
    Number.isInteger(rawConfig.defaultPageSize) &&
    rawConfig.defaultPageSize >= 1 &&
    rawConfig.defaultPageSize <= maxPageSize
  ) {
    defaultPageSize = rawConfig.defaultPageSize;
  } else {
    errors.push(
      `Config "defaultPageSize" must be an integer between 1 and ${maxPageSize}.`,
    );
    defaultPageSize = Math.min(DEFAULT_DASHBOARD_CONFIG.defaultPageSize, maxPageSize);
  }

  let searchDebounceMs = DEFAULT_DASHBOARD_CONFIG.searchDebounceMs;
  if (
    typeof rawConfig.searchDebounceMs === 'number' &&
    Number.isFinite(rawConfig.searchDebounceMs) &&
    rawConfig.searchDebounceMs >= 0 &&
    rawConfig.searchDebounceMs <= 2000
  ) {
    searchDebounceMs = rawConfig.searchDebounceMs;
  } else {
    errors.push('Config "searchDebounceMs" must be a finite number between 0 and 2000.');
  }

  let standardDatasetSize = DEFAULT_DASHBOARD_CONFIG.standardDatasetSize;
  if (
    typeof rawConfig.standardDatasetSize === 'number' &&
    Number.isInteger(rawConfig.standardDatasetSize) &&
    rawConfig.standardDatasetSize >= 0 &&
    rawConfig.standardDatasetSize <= 50000
  ) {
    standardDatasetSize = rawConfig.standardDatasetSize;
  } else {
    errors.push('Config "standardDatasetSize" must be an integer between 0 and 50000.');
  }

  let largeDatasetSize = DEFAULT_DASHBOARD_CONFIG.largeDatasetSize;
  if (
    typeof rawConfig.largeDatasetSize === 'number' &&
    Number.isInteger(rawConfig.largeDatasetSize) &&
    rawConfig.largeDatasetSize >= 0 &&
    rawConfig.largeDatasetSize <= 100000
  ) {
    largeDatasetSize = rawConfig.largeDatasetSize;
  } else {
    errors.push('Config "largeDatasetSize" must be an integer between 0 and 100000.');
  }

  let slowFilterWarningMs = DEFAULT_DASHBOARD_CONFIG.slowFilterWarningMs;
  if (rawConfig.slowFilterWarningMs !== undefined) {
    if (
      typeof rawConfig.slowFilterWarningMs === 'number' &&
      Number.isFinite(rawConfig.slowFilterWarningMs) &&
      rawConfig.slowFilterWarningMs > 0
    ) {
      slowFilterWarningMs = rawConfig.slowFilterWarningMs;
    } else {
      errors.push('Config "slowFilterWarningMs" must be a positive finite number.');
    }
  }

  let slowRenderWarningMs = DEFAULT_DASHBOARD_CONFIG.slowRenderWarningMs;
  if (rawConfig.slowRenderWarningMs !== undefined) {
    if (
      typeof rawConfig.slowRenderWarningMs === 'number' &&
      Number.isFinite(rawConfig.slowRenderWarningMs) &&
      rawConfig.slowRenderWarningMs > 0
    ) {
      slowRenderWarningMs = rawConfig.slowRenderWarningMs;
    } else {
      errors.push('Config "slowRenderWarningMs" must be a positive finite number.');
    }
  }

  const timingBudgets = validateTimingBudgets(
    rawConfig.timingBudgets,
    slowFilterWarningMs,
    slowRenderWarningMs,
    errors,
  );
  slowFilterWarningMs = timingBudgets.filterMaxMs;
  slowRenderWarningMs = timingBudgets.renderMaxMs;

  const persistence = validatePersistenceConfig(rawConfig.persistence, errors);
  const slotRules = validateSlotRules(rawConfig.slotRules, errors);

  const defaultSortField =
    typeof rawConfig.defaultSortField === 'string' &&
    VALID_SORT_FIELDS.includes(rawConfig.defaultSortField)
      ? rawConfig.defaultSortField
      : (errors.push(
          `Config "defaultSortField" must be one of: ${VALID_SORT_FIELDS.join(', ')}.`,
        ),
        DEFAULT_DASHBOARD_CONFIG.defaultSortField);

  const defaultSortDirection =
    rawConfig.defaultSortDirection === 'asc' || rawConfig.defaultSortDirection === 'desc'
      ? rawConfig.defaultSortDirection
      : (errors.push('Config "defaultSortDirection" must be "asc" or "desc".'),
        DEFAULT_DASHBOARD_CONFIG.defaultSortDirection);

  const departments = validateStringArray(
    rawConfig.departments,
    'departments',
    DEFAULT_DASHBOARD_CONFIG.departments,
    errors,
  );
  const statuses = validateStringArray(
    rawConfig.statuses,
    'statuses',
    DEFAULT_DASHBOARD_CONFIG.statuses,
    errors,
  );
  const appointmentTypes = validateStringArray(
    rawConfig.appointmentTypes,
    'appointmentTypes',
    DEFAULT_DASHBOARD_CONFIG.appointmentTypes,
    errors,
  );

  return {
    valid: errors.length === 0,
    errors,
    config: {
      hospitalName,
      facilityCode,
      defaultPageSize,
      maxPageSize,
      searchDebounceMs,
      standardDatasetSize,
      largeDatasetSize,
      slowFilterWarningMs,
      slowRenderWarningMs,
      defaultSortField,
      defaultSortDirection,
      timingBudgets,
      persistence,
      slotRules,
      departments,
      statuses,
      appointmentTypes,
    },
  };
}

/**
 * Loads and validates external JSON config with non-crashing fallback.
 *
 * @param {string} [configUrl='/config/dashboard-config.json']
 * @param {typeof fetch} [fetchImpl]
 */
export async function loadDashboardConfig(
  configUrl = '/config/dashboard-config.json',
  fetchImpl = typeof fetch === 'function' ? fetch : null,
) {
  if (typeof configUrl !== 'string' || configUrl.trim().length === 0) {
    const fallback = validateDashboardConfig(null);
    return {
      ...fallback,
      source: 'fallback',
      errors: ['Config URL must be a non-empty string.', ...fallback.errors],
    };
  }

  if (typeof fetchImpl !== 'function') {
    const fallback = validateDashboardConfig(DEFAULT_DASHBOARD_CONFIG);
    return {
      ...fallback,
      valid: false,
      source: 'fallback',
      errors: ['Fetch API unavailable; loaded validated built-in defaults.'],
    };
  }

  try {
    const response = await fetchImpl(configUrl, {
      headers: { Accept: 'application/json' },
    });

    if (!response || !response.ok) {
      const status = response ? response.status : 'unknown';
      const fallback = validateDashboardConfig(DEFAULT_DASHBOARD_CONFIG);
      return {
        ...fallback,
        valid: false,
        source: 'fallback',
        errors: [
          `Failed to load config from "${configUrl}" (HTTP ${status}); using validated fallback defaults.`,
        ],
      };
    }

    const parsed = await response.json();
    const validation = validateDashboardConfig(parsed);
    return {
      ...validation,
      source: validation.valid ? 'external' : 'external-with-fallbacks',
    };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    const fallback = validateDashboardConfig(DEFAULT_DASHBOARD_CONFIG);
    return {
      ...fallback,
      valid: false,
      source: 'fallback',
      errors: [
        `Error parsing or fetching config "${configUrl}": ${reason}. Using validated fallback defaults.`,
      ],
    };
  }
}

/**
 * Validates and normalizes filter criteria upfront without throwing on wrong types.
 *
 * @param {unknown} rawCriteria
 */
export function validateFilterCriteria(rawCriteria) {
  const errors = [];

  if (rawCriteria === undefined || rawCriteria === null) {
    return {
      valid: true,
      errors,
      criteriaInvalidObject: false,
      normalized: {
        query: '',
        department: 'all',
        status: 'all',
        appointmentType: 'all',
        urgentOnly: false,
        conflictsOnly: false,
        sortField: 'timeSlot',
        sortDirection: 'asc',
      },
    };
  }

  if (!isPlainObject(rawCriteria)) {
    errors.push('Invalid filter criteria: expected a plain object.');
    return {
      valid: false,
      errors,
      criteriaInvalidObject: true,
      normalized: {
        query: '',
        department: 'all',
        status: 'all',
        appointmentType: 'all',
        urgentOnly: false,
        conflictsOnly: false,
        sortField: 'timeSlot',
        sortDirection: 'asc',
      },
    };
  }

  let query = '';
  if (rawCriteria.query !== undefined && rawCriteria.query !== null) {
    if (typeof rawCriteria.query !== 'string') {
      errors.push('Invalid filter "query": expected a string.');
    } else {
      query = rawCriteria.query.trim();
    }
  }

  let department = 'all';
  if (rawCriteria.department !== undefined && rawCriteria.department !== null) {
    if (typeof rawCriteria.department !== 'string') {
      errors.push('Invalid filter "department": expected a string.');
    } else {
      department = rawCriteria.department.trim() || 'all';
    }
  }

  let status = 'all';
  if (rawCriteria.status !== undefined && rawCriteria.status !== null) {
    if (typeof rawCriteria.status !== 'string') {
      errors.push('Invalid filter "status": expected a string.');
    } else {
      status = rawCriteria.status.trim() || 'all';
    }
  }

  let appointmentType = 'all';
  if (rawCriteria.appointmentType !== undefined && rawCriteria.appointmentType !== null) {
    if (typeof rawCriteria.appointmentType !== 'string') {
      errors.push('Invalid filter "appointmentType": expected a string.');
    } else {
      appointmentType = rawCriteria.appointmentType.trim() || 'all';
    }
  }

  let urgentOnly = false;
  if (rawCriteria.urgentOnly !== undefined && rawCriteria.urgentOnly !== null) {
    if (typeof rawCriteria.urgentOnly !== 'boolean') {
      errors.push('Invalid filter "urgentOnly": expected a boolean.');
    } else {
      urgentOnly = rawCriteria.urgentOnly;
    }
  }

  let conflictsOnly = false;
  if (rawCriteria.conflictsOnly !== undefined && rawCriteria.conflictsOnly !== null) {
    if (typeof rawCriteria.conflictsOnly !== 'boolean') {
      errors.push('Invalid filter "conflictsOnly": expected a boolean.');
    } else {
      conflictsOnly = rawCriteria.conflictsOnly;
    }
  }

  let sortField = 'timeSlot';
  if (rawCriteria.sortField !== undefined && rawCriteria.sortField !== null) {
    if (
      typeof rawCriteria.sortField !== 'string' ||
      !VALID_SORT_FIELDS.includes(rawCriteria.sortField)
    ) {
      errors.push(
        `Invalid filter "sortField": expected one of ${VALID_SORT_FIELDS.join(', ')}.`,
      );
    } else {
      sortField = rawCriteria.sortField;
    }
  }

  let sortDirection = 'asc';
  if (rawCriteria.sortDirection !== undefined && rawCriteria.sortDirection !== null) {
    if (rawCriteria.sortDirection !== 'asc' && rawCriteria.sortDirection !== 'desc') {
      errors.push('Invalid filter "sortDirection": expected "asc" or "desc".');
    } else {
      sortDirection = rawCriteria.sortDirection;
    }
  }

  return {
    valid: errors.length === 0,
    errors,
    criteriaInvalidObject: false,
    normalized: {
      query,
      department,
      status,
      appointmentType,
      urgentOnly,
      conflictsOnly,
      sortField,
      sortDirection,
    },
  };
}

/**
 * Validates a single appointment record.
 *
 * @param {unknown} record
 * @param {number} index
 */
export function validateAppointmentRecord(record, index = 0) {
  if (!isPlainObject(record)) {
    return { valid: false, error: `Record[${index}] must be an object.` };
  }

  const requiredStringFields = [
    'id',
    'patientName',
    'department',
    'doctorName',
    'status',
    'timeSlot',
  ];

  for (let i = 0; i < requiredStringFields.length; i += 1) {
    const field = requiredStringFields[i];
    if (typeof record[field] !== 'string' || record[field].trim().length === 0) {
      return {
        valid: false,
        error: `Record[${index}].${field} must be a non-empty string.`,
      };
    }
  }

  return { valid: true, error: null };
}

/**
 * Validates a new booking form submission upfront against config & slotRules.
 *
 * @param {unknown} rawInput
 * @param {typeof DEFAULT_DASHBOARD_CONFIG} [config]
 */
export function validateBookingInput(rawInput, config = DEFAULT_DASHBOARD_CONFIG) {
  const errors = [];
  const rules = config?.slotRules || DEFAULT_SLOT_RULES;

  if (!isPlainObject(rawInput)) {
    return {
      valid: false,
      errors: ['Booking payload must be a plain object.'],
      sanitized: null,
    };
  }

  const patientName =
    typeof rawInput.patientName === 'string' ? rawInput.patientName.trim() : '';
  if (patientName.length < 2 || patientName.length > 80) {
    errors.push('Patient full name must be between 2 and 80 characters.');
  }

  const mrn = typeof rawInput.mrn === 'string' ? rawInput.mrn.trim().toUpperCase() : '';
  if (mrn.length > 0 && !/^[A-Z0-9-]{4,20}$/.test(mrn)) {
    errors.push('MRN must be 4–20 alphanumeric characters (e.g., MRN-402819).');
  }

  const department =
    typeof rawInput.department === 'string' ? rawInput.department.trim() : '';
  if (!config.departments.includes(department)) {
    errors.push('Please select a valid clinical department.');
  }

  const doctorName =
    typeof rawInput.doctorName === 'string' ? rawInput.doctorName.trim() : '';
  if (doctorName.length < 2 || doctorName.length > 80) {
    errors.push('Attending physician name must be between 2 and 80 characters.');
  }

  const timeSlot = typeof rawInput.timeSlot === 'string' ? rawInput.timeSlot.trim() : '';
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(timeSlot)) {
    errors.push('Time slot must use 24-hour HH:MM format (e.g., 09:30).');
  } else {
    const [hhStr, mmStr] = timeSlot.split(':');
    const hh = Number.parseInt(hhStr, 10);
    const mm = Number.parseInt(mmStr, 10);
    if (hh < rules.clinicStartHour || hh >= rules.clinicEndHour) {
      errors.push(
        `Time slot must fall within clinic hours (${String(rules.clinicStartHour).padStart(2, '0')}:00–${String(rules.clinicEndHour).padStart(2, '0')}:00).`,
      );
    } else if (mm % rules.slotIntervalMinutes !== 0) {
      errors.push(
        `Time slot minutes must align to ${rules.slotIntervalMinutes}-minute intervals.`,
      );
    }
  }

  const appointmentType =
    typeof rawInput.appointmentType === 'string' ? rawInput.appointmentType.trim() : '';
  if (!config.appointmentTypes.includes(appointmentType)) {
    errors.push('Please select a valid appointment type.');
  }

  const status =
    typeof rawInput.status === 'string' && config.statuses.includes(rawInput.status.trim())
      ? rawInput.status.trim()
      : config.statuses[0];

  const priority =
    rawInput.priority === 'Urgent' || rawInput.priority === 'Routine'
      ? rawInput.priority
      : 'Routine';

  const date =
    typeof rawInput.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawInput.date.trim())
      ? rawInput.date.trim()
      : '2026-12-11';

  const room =
    typeof rawInput.room === 'string' && rawInput.room.trim().length > 0
      ? rawInput.room.trim().slice(0, 16)
      : 'TBD';

  const notes =
    typeof rawInput.notes === 'string' ? rawInput.notes.trim().slice(0, 240) : '';

  return {
    valid: errors.length === 0,
    errors,
    sanitized:
      errors.length === 0
        ? {
            patientName,
            mrn: mrn || `MRN-${Math.floor(100000 + Math.random() * 899999)}`,
            department,
            doctorName,
            timeSlot,
            date,
            appointmentType,
            status,
            priority,
            room,
            notes,
          }
        : null,
  };
}
