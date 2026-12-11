import {
  compileSlotRules,
  detectSlotConflictsTimed,
  isUrgentWithCompiled,
} from './conflicts.js';
import {
  DEFAULT_SLOT_RULES,
  validateAppointmentRecord,
  validateFilterCriteria,
} from './validation.js';

/**
 * Returns high-resolution monotonic timestamp in milliseconds.
 * @returns {number}
 */
export function nowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Compares two appointment records according to sortField and sortDirection.
 *
 * @param {Record<string, any>} a
 * @param {Record<string, any>} b
 * @param {string} sortField
 * @param {'asc' | 'desc'} sortDirection
 * @returns {number}
 */
function compareAppointments(a, b, sortField, sortDirection) {
  const dir = sortDirection === 'desc' ? -1 : 1;

  if (sortField === 'waitMinutes') {
    const va = typeof a.waitMinutes === 'number' && Number.isFinite(a.waitMinutes) ? a.waitMinutes : 0;
    const vb = typeof b.waitMinutes === 'number' && Number.isFinite(b.waitMinutes) ? b.waitMinutes : 0;
    if (va !== vb) {
      return (va - vb) * dir;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  }

  const sa = typeof a[sortField] === 'string' ? a[sortField] : '';
  const sb = typeof b[sortField] === 'string' ? b[sortField] : '';

  if (sa < sb) return -1 * dir;
  if (sa > sb) return 1 * dir;

  if (sortField !== 'timeSlot') {
    const ta = typeof a.timeSlot === 'string' ? a.timeSlot : '';
    const tb = typeof b.timeSlot === 'string' ? b.timeSlot : '';
    if (ta < tb) return -1;
    if (ta > tb) return 1;
  }

  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Builds or retrieves a precomputed lowercase search string for an appointment record.
 * @param {Record<string, any>} item
 * @returns {string}
 */
function getSearchHaystack(item) {
  if (typeof item._searchIndex === 'string') {
    return item._searchIndex;
  }
  const parts = [
    item.patientName || '',
    item.id || '',
    item.mrn || '',
    item.doctorName || '',
    item.department || '',
    item.room || '',
    item.appointmentType || '',
    item.priority || '',
    item.notes || '',
  ];
  return parts.join(' ').toLowerCase();
}

/**
 * High-performance, zero-dependency real-time filtering, urgent-slot filtering,
 * conflict filtering, and sorting engine with measured execution timing in milliseconds.
 *
 * @param {unknown} appointments
 * @param {unknown} [criteria]
 * @param {{
 *   validateRecords?: boolean,
 *   skipSort?: boolean,
 *   slotRules?: Record<string, any>,
 *   conflictById?: Record<string, any>,
 *   includeConflicts?: boolean
 * }} [options]
 */
export function filterAppointmentsTimed(appointments, criteria = {}, options = {}) {
  const startTime = nowMs();
  const validationErrors = [];
  const departmentCounts = Object.create(null);
  const statusCounts = Object.create(null);

  if (!Array.isArray(appointments)) {
    validationErrors.push('Invalid appointments input: expected an array.');
    return {
      results: [],
      totalScanned: 0,
      matchedCount: 0,
      rejectedCount: 0,
      urgentCount: 0,
      conflictCount: 0,
      departmentCounts,
      statusCounts,
      conflictById: Object.create(null),
      conflictMs: 0,
      filterMs: Number((nowMs() - startTime).toFixed(3)),
      validationErrors,
      appliedCriteria: validateFilterCriteria(null).normalized,
    };
  }

  const criteriaCheck = validateFilterCriteria(criteria);
  if (!criteriaCheck.valid) {
    for (let i = 0; i < criteriaCheck.errors.length; i += 1) {
      validationErrors.push(criteriaCheck.errors[i]);
    }
  }

  if (criteriaCheck.criteriaInvalidObject) {
    return {
      results: [],
      totalScanned: appointments.length,
      matchedCount: 0,
      rejectedCount: 0,
      urgentCount: 0,
      conflictCount: 0,
      departmentCounts,
      statusCounts,
      conflictById: Object.create(null),
      conflictMs: 0,
      filterMs: Number((nowMs() - startTime).toFixed(3)),
      validationErrors,
      appliedCriteria: criteriaCheck.normalized,
    };
  }

  const {
    query,
    department,
    status,
    appointmentType,
    urgentOnly,
    conflictsOnly,
    sortField,
    sortDirection,
  } = criteriaCheck.normalized;

  const slotRules = options && options.slotRules ? options.slotRules : DEFAULT_SLOT_RULES;
  const compiledRules = compileSlotRules(slotRules);
  let conflictById = options && options.conflictById ? options.conflictById : null;
  let conflictMs = 0;

  if (!conflictById && (conflictsOnly || (options && options.includeConflicts !== false))) {
    const conflictSummary = detectSlotConflictsTimed(appointments, slotRules);
    conflictById = conflictSummary.conflictById;
    conflictMs = conflictSummary.conflictMs;
  } else if (!conflictById) {
    conflictById = Object.create(null);
  }

  const queryLower = query.toLowerCase();
  const hasQuery = queryLower.length > 0;
  const deptLower = department.toLowerCase();
  const hasDept = deptLower !== 'all';
  const statusLower = status.toLowerCase();
  const hasStatus = statusLower !== 'all';
  const typeLower = appointmentType.toLowerCase();
  const hasType = typeLower !== 'all';
  const shouldValidateRecords = options && options.validateRecords === true;

  const results = [];
  let totalScanned = 0;
  let rejectedCount = 0;
  let urgentCount = 0;
  let conflictCount = 0;

  for (let i = 0; i < appointments.length; i += 1) {
    const item = appointments[i];

    if (
      item === null ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      typeof item.patientName !== 'string' ||
      typeof item.department !== 'string' ||
      typeof item.status !== 'string'
    ) {
      rejectedCount += 1;
      if (rejectedCount <= 5) {
        validationErrors.push(`Skipped malformed appointment at index ${i}.`);
      }
      continue;
    }

    if (shouldValidateRecords) {
      const check = validateAppointmentRecord(item, i);
      if (!check.valid) {
        rejectedCount += 1;
        if (rejectedCount <= 5) {
          validationErrors.push(check.error);
        }
        continue;
      }
    }

    totalScanned += 1;

    if (hasQuery && getSearchHaystack(item).indexOf(queryLower) === -1) {
      continue;
    }

    if (
      hasType &&
      (typeof item.appointmentType !== 'string' ||
        item.appointmentType.toLowerCase() !== typeLower)
    ) {
      continue;
    }

    const itemIsUrgent = isUrgentWithCompiled(item, compiledRules);
    const itemHasConflict = Boolean(item.id && conflictById[item.id]);

    const itemDept = item.department;
    const itemStatus = item.status;
    const deptMatches = !hasDept || itemDept.toLowerCase() === deptLower;
    const statusMatches = !hasStatus || itemStatus.toLowerCase() === statusLower;

    if (deptMatches && statusMatches) {
      if (itemIsUrgent) urgentCount += 1;
      if (itemHasConflict) conflictCount += 1;
    }

    if (urgentOnly && !itemIsUrgent) {
      continue;
    }
    if (conflictsOnly && !itemHasConflict) {
      continue;
    }

    if (statusMatches) {
      departmentCounts[itemDept] = (departmentCounts[itemDept] || 0) + 1;
    }
    if (deptMatches) {
      statusCounts[itemStatus] = (statusCounts[itemStatus] || 0) + 1;
    }

    if (deptMatches && statusMatches) {
      results.push(item);
    }
  }

  if (rejectedCount > 5) {
    validationErrors.push(`Total malformed records skipped: ${rejectedCount}.`);
  }

  if (!(options && options.skipSort) && results.length > 1) {
    results.sort((a, b) => compareAppointments(a, b, sortField, sortDirection));
  }

  const elapsedMs = Number((nowMs() - startTime).toFixed(3));

  return {
    results,
    totalScanned,
    matchedCount: results.length,
    rejectedCount,
    urgentCount,
    conflictCount,
    departmentCounts,
    statusCounts,
    conflictById,
    conflictMs,
    filterMs: elapsedMs,
    validationErrors,
    appliedCriteria: criteriaCheck.normalized,
  };
}
