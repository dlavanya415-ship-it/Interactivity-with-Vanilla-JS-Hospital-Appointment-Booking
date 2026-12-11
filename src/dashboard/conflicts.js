import { DEFAULT_SLOT_RULES, isPlainObject } from './validation.js';

function nowMsLocal() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Normalizes slot rules safely even if partial or wrong-type overrides are passed.
 * @param {unknown} rawRules
 */
export function resolveSlotRules(rawRules) {
  if (!isPlainObject(rawRules)) {
    return DEFAULT_SLOT_RULES;
  }
  return {
    slotIntervalMinutes:
      typeof rawRules.slotIntervalMinutes === 'number' && rawRules.slotIntervalMinutes >= 5
        ? rawRules.slotIntervalMinutes
        : DEFAULT_SLOT_RULES.slotIntervalMinutes,
    clinicStartHour:
      typeof rawRules.clinicStartHour === 'number'
        ? rawRules.clinicStartHour
        : DEFAULT_SLOT_RULES.clinicStartHour,
    clinicEndHour:
      typeof rawRules.clinicEndHour === 'number'
        ? rawRules.clinicEndHour
        : DEFAULT_SLOT_RULES.clinicEndHour,
    maxBookingsPerDoctorSlot:
      typeof rawRules.maxBookingsPerDoctorSlot === 'number' &&
      rawRules.maxBookingsPerDoctorSlot >= 1
        ? rawRules.maxBookingsPerDoctorSlot
        : DEFAULT_SLOT_RULES.maxBookingsPerDoctorSlot,
    maxBookingsPerRoomSlot:
      typeof rawRules.maxBookingsPerRoomSlot === 'number' &&
      rawRules.maxBookingsPerRoomSlot >= 1
        ? rawRules.maxBookingsPerRoomSlot
        : DEFAULT_SLOT_RULES.maxBookingsPerRoomSlot,
    allowSamePatientDoubleBooking:
      typeof rawRules.allowSamePatientDoubleBooking === 'boolean'
        ? rawRules.allowSamePatientDoubleBooking
        : DEFAULT_SLOT_RULES.allowSamePatientDoubleBooking,
    inactiveStatuses: Array.isArray(rawRules.inactiveStatuses)
      ? rawRules.inactiveStatuses
      : DEFAULT_SLOT_RULES.inactiveStatuses,
    urgentDepartments: Array.isArray(rawRules.urgentDepartments)
      ? rawRules.urgentDepartments
      : DEFAULT_SLOT_RULES.urgentDepartments,
    urgentAppointmentTypes: Array.isArray(rawRules.urgentAppointmentTypes)
      ? rawRules.urgentAppointmentTypes
      : DEFAULT_SLOT_RULES.urgentAppointmentTypes,
    urgentWaitThresholdMinutes:
      typeof rawRules.urgentWaitThresholdMinutes === 'number' &&
      Number.isFinite(rawRules.urgentWaitThresholdMinutes)
        ? rawRules.urgentWaitThresholdMinutes
        : DEFAULT_SLOT_RULES.urgentWaitThresholdMinutes,
  };
}

/**
 * Builds a fast lowercase lookup Set from an array of strings.
 * @param {unknown} list
 * @returns {Set<string>}
 */
function buildLowerSet(list) {
  const set = new Set();
  if (!Array.isArray(list)) return set;
  for (let i = 0; i < list.length; i += 1) {
    if (typeof list[i] === 'string' && list[i].trim().length > 0) {
      set.add(list[i].trim().toLowerCase());
    }
  }
  return set;
}

/**
 * Pre-compiles slotRules lookup Sets once per scan instead of per record.
 * @param {unknown} rawSlotRules
 */
export function compileSlotRules(rawSlotRules = DEFAULT_SLOT_RULES) {
  if (rawSlotRules && rawSlotRules._compiled === true) {
    return rawSlotRules;
  }
  const rules = resolveSlotRules(rawSlotRules);
  return {
    _compiled: true,
    rules,
    inactiveSet: buildLowerSet(rules.inactiveStatuses),
    urgentDepts: buildLowerSet(rules.urgentDepartments),
    urgentTypes: buildLowerSet(rules.urgentAppointmentTypes),
    urgentWaitThresholdMinutes: rules.urgentWaitThresholdMinutes,
  };
}

/**
 * Fast urgent-slot predicate accepting either raw or pre-compiled slotRules.
 * @param {unknown} record
 * @param {ReturnType<typeof compileSlotRules>} compiled
 * @returns {boolean}
 */
export function isUrgentWithCompiled(record, compiled) {
  if (!isPlainObject(record)) return false;

  if (
    record.isUrgent === true ||
    (typeof record.priority === 'string' && record.priority.trim().toLowerCase() === 'urgent')
  ) {
    return true;
  }

  if (
    typeof record.department === 'string' &&
    compiled.urgentDepts.has(record.department.trim().toLowerCase())
  ) {
    return true;
  }

  if (
    typeof record.appointmentType === 'string' &&
    compiled.urgentTypes.has(record.appointmentType.trim().toLowerCase())
  ) {
    return true;
  }

  if (
    typeof record.waitMinutes === 'number' &&
    Number.isFinite(record.waitMinutes) &&
    record.waitMinutes >= compiled.urgentWaitThresholdMinutes
  ) {
    const statusLower =
      typeof record.status === 'string' ? record.status.trim().toLowerCase() : '';
    if (!compiled.inactiveSet.has(statusLower)) {
      return true;
    }
  }

  return false;
}

/**
 * Determines whether an appointment qualifies as an urgent slot under externalized slotRules.
 * Never throws on malformed or wrong-type record properties.
 *
 * @param {unknown} record
 * @param {unknown} [rawSlotRules]
 * @returns {boolean}
 */
export function isUrgentAppointment(record, rawSlotRules = DEFAULT_SLOT_RULES) {
  if (!isPlainObject(record)) return false;
  return isUrgentWithCompiled(record, compileSlotRules(rawSlotRules));
}

const MASK_SUMMARY = [
  '',
  'Physician double-booked',
  'Room overlap',
  'Physician double-booked · Room overlap',
  'Patient double-booked',
  'Physician double-booked · Patient double-booked',
  'Room overlap · Patient double-booked',
  'Physician double-booked · Room overlap · Patient double-booked',
];

const MASK_TYPES = [
  [],
  ['doctor-slot'],
  ['room-slot'],
  ['doctor-slot', 'room-slot'],
  ['patient-slot'],
  ['doctor-slot', 'patient-slot'],
  ['room-slot', 'patient-slot'],
  ['doctor-slot', 'room-slot', 'patient-slot'],
];

/**
 * Marks overbooked slot buckets directly into conflictById using a shared preview slice.
 */
function flagBucketMap(map, conflictById, flagBit, maxAllowed, state) {
  let flaggedRecords = 0;
  for (const bucket of map.values()) {
    const len = bucket.length;
    if (len <= maxAllowed) continue;

    const previewLimit = len < 6 ? len : 6;
    const bucketPreview = new Array(previewLimit);
    for (let p = 0; p < previewLimit; p += 1) {
      bucketPreview[p] = bucket[p].id;
    }

    const peerDelta = len - 1;
    for (let i = 0; i < len; i += 1) {
      const id = bucket[i].id;
      let entry = conflictById[id];
      if (entry === undefined) {
        let peers = bucketPreview;
        if (i < previewLimit) {
          peers = [];
          for (let p = 0; p < previewLimit; p += 1) {
            if (p !== i) peers.push(bucketPreview[p]);
          }
        }
        entry = {
          _mask: flagBit,
          types: MASK_TYPES[flagBit],
          peerIds: peers,
          peerCount: peerDelta,
          summary: MASK_SUMMARY[flagBit],
        };
        conflictById[id] = entry;
        state.conflictCount += 1;
        flaggedRecords += 1;
      } else {
        if ((entry._mask & flagBit) === 0) {
          const nextMask = entry._mask | flagBit;
          entry._mask = nextMask;
          entry.types = MASK_TYPES[nextMask];
          entry.summary = MASK_SUMMARY[nextMask];
          flaggedRecords += 1;
        }
        entry.peerCount += peerDelta;
      }
    }
  }
  return flaggedRecords;
}

/**
 * Detects double-bookings and slot conflicts (physician, room, and patient)
 * in a single O(N) pass with bitmask flags and zero quadratic peer loops.
 *
 * @param {unknown} appointments
 * @param {unknown} [rawSlotRules]
 */
export function detectSlotConflictsTimed(appointments, rawSlotRules = DEFAULT_SLOT_RULES) {
  const startTime = nowMsLocal();
  const validationErrors = [];
  const conflictById = Object.create(null);

  if (!Array.isArray(appointments)) {
    validationErrors.push('Invalid appointments input for conflict detection: expected an array.');
    return {
      conflictById,
      conflictCount: 0,
      doctorConflictCount: 0,
      roomConflictCount: 0,
      patientConflictCount: 0,
      conflictMs: Number((nowMsLocal() - startTime).toFixed(3)),
      validationErrors,
    };
  }

  const compiled = compileSlotRules(rawSlotRules);
  const rules = compiled.rules;
  const inactiveSet = compiled.inactiveSet;
  const checkPatient = !rules.allowSamePatientDoubleBooking;

  const doctorBuckets = new Map();
  const roomBuckets = new Map();
  const patientBuckets = checkPatient ? new Map() : null;
  const lowerCache = new Map();

  const toLowerCached = (str) => {
    let val = lowerCache.get(str);
    if (val === undefined) {
      val = str.toLowerCase();
      if (lowerCache.size < 512) {
        lowerCache.set(str, val);
      }
    }
    return val;
  };

  for (let i = 0; i < appointments.length; i += 1) {
    const item = appointments[i];
    if (
      item === null ||
      typeof item !== 'object' ||
      Array.isArray(item) ||
      typeof item.id !== 'string' ||
      typeof item.timeSlot !== 'string' ||
      typeof item.status !== 'string'
    ) {
      continue;
    }

    const statusLower = toLowerCached(item.status);
    if (inactiveSet.has(statusLower)) {
      continue;
    }

    const slotPrefix =
      typeof item.date === 'string' && item.date.length > 0 && item.date !== '2026-12-11'
        ? `${item.date}|${item.timeSlot}|`
        : `${item.timeSlot}|`;

    if (typeof item.doctorName === 'string' && item.doctorName.length > 0) {
      const docKey = slotPrefix + toLowerCached(item.doctorName);
      let bucket = doctorBuckets.get(docKey);
      if (bucket === undefined) {
        bucket = [item];
        doctorBuckets.set(docKey, bucket);
      } else {
        bucket.push(item);
      }
    }

    if (typeof item.room === 'string' && item.room.length > 0) {
      const roomNorm = toLowerCached(item.room);
      if (roomNorm !== 'tbd') {
        const roomKey = slotPrefix + roomNorm;
        let bucket = roomBuckets.get(roomKey);
        if (bucket === undefined) {
          bucket = [item];
          roomBuckets.set(roomKey, bucket);
        } else {
          bucket.push(item);
        }
      }
    }

    if (checkPatient) {
      const patientIdentity =
        typeof item.mrn === 'string' && item.mrn.length > 0
          ? item.mrn.toLowerCase()
          : typeof item.patientName === 'string'
            ? item.patientName.toLowerCase()
            : '';
      if (patientIdentity.length > 0) {
        const patKey = slotPrefix + patientIdentity;
        let bucket = patientBuckets.get(patKey);
        if (bucket === undefined) {
          bucket = [item];
          patientBuckets.set(patKey, bucket);
        } else {
          bucket.push(item);
        }
      }
    }
  }

  const state = { conflictCount: 0 };

  // Bitmasks: 1 = doctor-slot, 2 = room-slot, 4 = patient-slot
  const doctorConflictCount = flagBucketMap(
    doctorBuckets,
    conflictById,
    1,
    rules.maxBookingsPerDoctorSlot,
    state,
  );
  const roomConflictCount = flagBucketMap(
    roomBuckets,
    conflictById,
    2,
    rules.maxBookingsPerRoomSlot,
    state,
  );
  const patientConflictCount = checkPatient
    ? flagBucketMap(patientBuckets, conflictById, 4, 1, state)
    : 0;

  return {
    conflictById,
    conflictCount: state.conflictCount,
    doctorConflictCount,
    roomConflictCount,
    patientConflictCount,
    conflictMs: Number((nowMsLocal() - startTime).toFixed(3)),
    validationErrors,
  };
}

/**
 * Checks upfront whether a candidate booking conflicts with existing active appointments.
 *
 * @param {unknown} candidate
 * @param {unknown} existingAppointments
 * @param {unknown} [rawSlotRules]
 */
export function checkBookingConflict(
  candidate,
  existingAppointments,
  rawSlotRules = DEFAULT_SLOT_RULES,
) {
  const startTime = nowMsLocal();
  const conflicts = [];

  if (!isPlainObject(candidate) || !Array.isArray(existingAppointments)) {
    return {
      hasConflict: false,
      conflicts,
      conflictMs: Number((nowMsLocal() - startTime).toFixed(3)),
      validationErrors: ['Invalid candidate or appointments list for conflict check.'],
    };
  }

  const compiled = compileSlotRules(rawSlotRules);
  const rules = compiled.rules;
  const inactiveSet = compiled.inactiveSet;
  const candidateStatus =
    typeof candidate.status === 'string' ? candidate.status.trim().toLowerCase() : '';
  if (inactiveSet.has(candidateStatus)) {
    return {
      hasConflict: false,
      conflicts,
      conflictMs: Number((nowMsLocal() - startTime).toFixed(3)),
      validationErrors: [],
    };
  }

  const targetDate =
    typeof candidate.date === 'string' && candidate.date.trim()
      ? candidate.date.trim()
      : '2026-12-11';
  const targetTime = typeof candidate.timeSlot === 'string' ? candidate.timeSlot.trim() : '';
  const targetDoctor =
    typeof candidate.doctorName === 'string' ? candidate.doctorName.trim().toLowerCase() : '';
  const targetRoom =
    typeof candidate.room === 'string' ? candidate.room.trim().toLowerCase() : '';
  const targetMrn =
    typeof candidate.mrn === 'string' ? candidate.mrn.trim().toLowerCase() : '';
  const targetPatient =
    typeof candidate.patientName === 'string' ? candidate.patientName.trim().toLowerCase() : '';

  let doctorMatches = 0;
  let roomMatches = 0;
  const doctorPeers = [];
  const roomPeers = [];
  const patientPeers = [];

  for (let i = 0; i < existingAppointments.length; i += 1) {
    const item = existingAppointments[i];
    if (!isPlainObject(item) || typeof item.id !== 'string') continue;
    if (candidate.id && item.id === candidate.id) continue;

    const itemStatus = typeof item.status === 'string' ? item.status.trim().toLowerCase() : '';
    if (inactiveSet.has(itemStatus)) continue;

    const itemDate =
      typeof item.date === 'string' && item.date.trim() ? item.date.trim() : '2026-12-11';
    const itemTime = typeof item.timeSlot === 'string' ? item.timeSlot.trim() : '';

    if (itemDate !== targetDate || itemTime !== targetTime) continue;

    if (
      targetDoctor &&
      typeof item.doctorName === 'string' &&
      item.doctorName.trim().toLowerCase() === targetDoctor
    ) {
      doctorMatches += 1;
      doctorPeers.push(item.id);
    }

    if (
      targetRoom &&
      targetRoom !== 'tbd' &&
      typeof item.room === 'string' &&
      item.room.trim().toLowerCase() === targetRoom
    ) {
      roomMatches += 1;
      roomPeers.push(item.id);
    }

    if (!rules.allowSamePatientDoubleBooking) {
      const itemMrn = typeof item.mrn === 'string' ? item.mrn.trim().toLowerCase() : '';
      const itemPat =
        typeof item.patientName === 'string' ? item.patientName.trim().toLowerCase() : '';
      const sameMrn = targetMrn && itemMrn && targetMrn === itemMrn;
      const samePat = !targetMrn && targetPatient && itemPat && targetPatient === itemPat;
      if (sameMrn || samePat) {
        patientPeers.push(item.id);
      }
    }
  }

  if (doctorMatches >= rules.maxBookingsPerDoctorSlot) {
    conflicts.push({
      type: 'doctor-slot',
      message: `${candidate.doctorName} already has ${doctorMatches} booking(s) at ${targetTime} (${doctorPeers.slice(0, 3).join(', ')}).`,
      peerIds: doctorPeers,
    });
  }

  if (roomMatches >= rules.maxBookingsPerRoomSlot) {
    conflicts.push({
      type: 'room-slot',
      message: `Room ${candidate.room} is already occupied at ${targetTime} (${roomPeers.slice(0, 3).join(', ')}).`,
      peerIds: roomPeers,
    });
  }

  if (patientPeers.length > 0) {
    conflicts.push({
      type: 'patient-slot',
      message: `Patient already has an active appointment at ${targetTime} (${patientPeers.slice(0, 3).join(', ')}).`,
      peerIds: patientPeers,
    });
  }

  return {
    hasConflict: conflicts.length > 0,
    conflicts,
    conflictMs: Number((nowMsLocal() - startTime).toFixed(3)),
    validationErrors: [],
  };
}
