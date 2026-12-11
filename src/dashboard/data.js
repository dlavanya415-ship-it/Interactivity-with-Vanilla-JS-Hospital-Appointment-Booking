import { DEFAULT_DASHBOARD_CONFIG } from './validation.js';

const FIRST_NAMES = [
  'Eleanor', 'Marcus', 'Priya', 'Daniel', 'Sofia', 'Liam', 'Nadia', 'Kenji',
  'Hannah', 'Mateo', 'Chloe', 'Samuel', 'Amara', 'David', 'Fatima', 'Lucas',
  'Olivia', 'Benjamin', 'Zara', 'Noah', 'Mei', 'Ethan', 'Carmen', 'Julian',
  'Sana', 'Arthur', 'Rachel', 'Tariq', 'Grace', 'Owen', 'Leila', 'Victor',
];

const LAST_NAMES = [
  'Vance', 'Chen', 'Patel', 'Alvarez', 'Kowalski', 'Okafor', 'Lindqvist', 'Sato',
  'Mercer', 'Hassan', 'Bauer', 'Kim', 'Romero', 'Gallagher', 'Nair', 'Morales',
  'Bennett', 'Ibrahim', 'Novak', 'Fitzgerald', 'Cho', 'Das', 'Fernandez', 'Wright',
];

const DOCTORS_BY_DEPARTMENT = {
  Cardiology: ['Dr. Maya Lin', 'Dr. Robert Sterling', 'Dr. Arjun Mehta'],
  Neurology: ['Dr. Claire Beaumont', 'Dr. Vikram Rao', 'Dr. Elena Rostova'],
  Orthopedics: ['Dr. Thomas Vance', 'Dr. Keiko Takahashi', 'Dr. Marcus Bell'],
  Pediatrics: ['Dr. Sarah Jenkins', 'Dr. Omar Farooq', 'Dr. Nina Alvarez'],
  Oncology: ['Dr. Henrik Lind', 'Dr. Priya Kapoor', 'Dr. David Osei'],
  Dermatology: ['Dr. Camille Laurent', 'Dr. Jason Park', 'Dr. Lucia Gomez'],
  'General Medicine': ['Dr. Samuel Brooks', 'Dr. Grace Okonkwo', 'Dr. Alan Rivera'],
  'Emergency Triage': ['Dr. Nadia Khoury', 'Dr. Peter Callahan', 'Dr. Fiona Grant'],
};

const ROOM_PREFIX_BY_DEPARTMENT = {
  Cardiology: 'C',
  Neurology: 'N',
  Orthopedics: 'OR',
  Pediatrics: 'PD',
  Oncology: 'ON',
  Dermatology: 'DM',
  'General Medicine': 'GM',
  'Emergency Triage': 'ET',
};

const CLINICAL_NOTES = [
  'Annual cardiac rhythm review and ECG follow-up',
  'Post-operative mobility evaluation and imaging check',
  'Routine blood panel and blood pressure titration',
  'Migraine frequency assessment and prescription review',
  'Pre-surgical clearance and anesthesia consultation',
  'Follow-up diagnostic scan interpretation',
  'Acute symptom triage and vital signs stabilization',
  'Telehealth medication adherence review',
];

/**
 * Deterministic PRNG (Mulberry32) for reproducible datasets and benchmarks.
 * @param {number} seed
 * @returns {() => number}
 */
function createSeededRandom(seed) {
  let state = seed >>> 0;
  return function nextRandom() {
    state += 0x6d2b79f5;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Formats an integer slot index into 24-hour HH:MM within configured clinic hours.
 * @param {number} slotIndex
 * @param {number} startHour
 * @param {number} endHour
 * @param {number} intervalMinutes
 * @returns {string}
 */
function formatTimeSlot(slotIndex, startHour, endHour, intervalMinutes) {
  const slotsPerHour = Math.max(1, Math.floor(60 / intervalMinutes));
  const totalSlots = Math.max(1, (endHour - startHour) * slotsPerHour);
  const wrapped = slotIndex % totalSlots;
  const totalMinutes = startHour * 60 + wrapped * intervalMinutes;
  const hours = Math.floor(totalMinutes / 60);
  const mins = totalMinutes % 60;
  return `${hours < 10 ? '0' : ''}${hours}:${mins < 10 ? '0' : ''}${mins}`;
}

/**
 * Generates a deterministic array of hospital appointment records.
 *
 * @param {number} count
 * @param {typeof DEFAULT_DASHBOARD_CONFIG} [config]
 * @param {number} [seed=20261210]
 * @returns {Array<Record<string, any>>}
 */
export function generateAppointmentsDataset(
  count,
  config = DEFAULT_DASHBOARD_CONFIG,
  seed = 20261210,
) {
  if (typeof count !== 'number' || !Number.isFinite(count) || count <= 0) {
    return [];
  }

  const safeCount = Math.min(Math.floor(count), 100000);
  const departments =
    Array.isArray(config?.departments) && config.departments.length > 0
      ? config.departments
      : DEFAULT_DASHBOARD_CONFIG.departments;
  const statuses =
    Array.isArray(config?.statuses) && config.statuses.length > 0
      ? config.statuses
      : DEFAULT_DASHBOARD_CONFIG.statuses;
  const appointmentTypes =
    Array.isArray(config?.appointmentTypes) && config.appointmentTypes.length > 0
      ? config.appointmentTypes
      : DEFAULT_DASHBOARD_CONFIG.appointmentTypes;
  const rules = config?.slotRules || DEFAULT_DASHBOARD_CONFIG.slotRules;

  const startHour = typeof rules.clinicStartHour === 'number' ? rules.clinicStartHour : 8;
  const endHour = typeof rules.clinicEndHour === 'number' ? rules.clinicEndHour : 19;
  const intervalMinutes =
    typeof rules.slotIntervalMinutes === 'number' ? rules.slotIntervalMinutes : 15;

  const rand = createSeededRandom(seed);
  const records = new Array(safeCount);

  for (let i = 0; i < safeCount; i += 1) {
    const first = FIRST_NAMES[Math.floor(rand() * FIRST_NAMES.length)];
    const last = LAST_NAMES[Math.floor(rand() * LAST_NAMES.length)];
    const patientName = `${first} ${last}`;
    const department = departments[Math.floor(rand() * departments.length)];
    const doctorPool = DOCTORS_BY_DEPARTMENT[department] || ['Dr. Alex Morgan'];
    const doctorName = doctorPool[Math.floor(rand() * doctorPool.length)];
    const appointmentType =
      appointmentTypes[Math.floor(rand() * appointmentTypes.length)];

    const statusRoll = rand();
    let status = statuses[0];
    if (statuses.length >= 5) {
      if (statusRoll < 0.36) status = statuses[0]; // Confirmed
      else if (statusRoll < 0.58) status = statuses[1]; // Checked In
      else if (statusRoll < 0.76) status = statuses[2]; // Pending
      else if (statusRoll < 0.91) status = statuses[3]; // Completed
      else status = statuses[4]; // Cancelled
    } else {
      status = statuses[Math.floor(statusRoll * statuses.length)];
    }

    const idNum = i + 1;
    const id = `APT-${String(idNum).padStart(5, '0')}`;
    const mrn = `MRN-${100000 + Math.floor(rand() * 899999)}`;
    const timeSlot = formatTimeSlot(
      Math.floor(rand() * 44),
      startHour,
      endHour,
      intervalMinutes,
    );
    const roomPrefix = ROOM_PREFIX_BY_DEPARTMENT[department] || 'CL';
    const roomNumber = 101 + Math.floor(rand() * 18);
    const room = `${roomPrefix}-${roomNumber}`;
    const waitMinutes =
      status === 'Checked In' || status === 'Pending'
        ? Math.floor(rand() * 34) + 2
        : 0;
    const age = 4 + Math.floor(rand() * 84);
    const priority = rand() < 0.12 ? 'Urgent' : 'Routine';
    const notes = CLINICAL_NOTES[Math.floor(rand() * CLINICAL_NOTES.length)];

    records[i] = {
      id,
      mrn,
      patientName,
      age,
      department,
      doctorName,
      appointmentType,
      status,
      priority,
      timeSlot,
      date: '2026-12-11',
      room,
      waitMinutes,
      notes,
      _searchIndex: `${patientName} ${id} ${mrn} ${doctorName} ${department} ${room} ${appointmentType} ${priority} ${notes}`.toLowerCase(),
    };
  }

  return records;
}
