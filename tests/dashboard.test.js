import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_DASHBOARD_CONFIG,
  loadDashboardConfig,
  validateBookingInput,
  validateDashboardConfig,
} from '../src/dashboard/validation.js';
import { HospitalBookingDashboard } from '../src/dashboard/HospitalBookingDashboard.js';
import { MockDocument } from './dom-stub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../config/dashboard-config.json');

test('external config/dashboard-config.json parses and passes strict validation including slotRules and timingBudgets', async () => {
  const rawJson = await fs.readFile(CONFIG_PATH, 'utf8');
  const parsed = JSON.parse(rawJson);
  const check = validateDashboardConfig(parsed);

  assert.equal(check.valid, true);
  assert.deepEqual(check.errors, []);
  assert.equal(check.config.hospitalName, parsed.hospitalName);
  assert.equal(check.config.searchDebounceMs, 0);
  assert.equal(check.config.largeDatasetSize, 10000);
  assert.equal(check.config.slotRules.maxBookingsPerDoctorSlot, 1);
  assert.equal(check.config.timingBudgets.totalInteractionMaxMs, 25);
  assert.equal(check.config.timingBudgets.coldLoadMaxMs, 45);
  assert.equal(check.config.persistence.syncUrl, true);
  assert.equal(check.config.persistence.syncLocalStorage, true);
});

test('validateDashboardConfig: rejects wrong-type inputs including nested slotRules and timingBudgets cleanly', () => {
  const wrongObjects = [null, undefined, [], 'string-config', 42];
  for (const input of wrongObjects) {
    const res = validateDashboardConfig(input);
    assert.equal(res.valid, false);
    assert.ok(res.errors.length > 0);
    assert.equal(res.config.hospitalName, DEFAULT_DASHBOARD_CONFIG.hospitalName);
  }

  const wrongFields = validateDashboardConfig({
    hospitalName: 123,
    facilityCode: '',
    defaultPageSize: 'twenty-five',
    maxPageSize: -5,
    searchDebounceMs: 'fast',
    standardDatasetSize: null,
    largeDatasetSize: {},
    timingBudgets: {
      filterMaxMs: -1,
      renderMaxMs: 'slow',
      conflictDetectionMaxMs: null,
      totalInteractionMaxMs: 0,
    },
    slotRules: {
      slotIntervalMinutes: 3,
      clinicStartHour: 99,
      clinicEndHour: 2,
      maxBookingsPerDoctorSlot: 0,
      maxBookingsPerRoomSlot: 'one',
      allowSamePatientDoubleBooking: 'no',
      inactiveStatuses: 'Cancelled',
      urgentDepartments: 42,
      urgentAppointmentTypes: null,
      urgentWaitThresholdMinutes: -10,
    },
    defaultSortField: 'nonExistentField',
    defaultSortDirection: 'upwards',
    departments: 'Cardiology',
    statuses: [123, null],
    appointmentTypes: [],
  });

  assert.equal(wrongFields.valid, false);
  assert.ok(wrongFields.errors.length >= 20);
  assert.equal(wrongFields.config.defaultPageSize, DEFAULT_DASHBOARD_CONFIG.defaultPageSize);
  assert.equal(
    wrongFields.config.slotRules.maxBookingsPerDoctorSlot,
    DEFAULT_DASHBOARD_CONFIG.slotRules.maxBookingsPerDoctorSlot,
  );
  assert.equal(
    wrongFields.config.timingBudgets.totalInteractionMaxMs,
    DEFAULT_DASHBOARD_CONFIG.timingBudgets.totalInteractionMaxMs,
  );
});

test('loadDashboardConfig: gracefully handles HTTP failures, network errors, and malformed JSON', async () => {
  const httpFail = await loadDashboardConfig('/config/dashboard-config.json', async () => ({
    ok: false,
    status: 404,
  }));
  assert.equal(httpFail.valid, false);
  assert.equal(httpFail.source, 'fallback');
  assert.ok(httpFail.errors[0].includes('404'));

  const networkFail = await loadDashboardConfig('/config/dashboard-config.json', async () => {
    throw new Error('ECONNREFUSED');
  });
  assert.equal(networkFail.valid, false);
  assert.equal(networkFail.source, 'fallback');
  assert.ok(networkFail.errors[0].includes('ECONNREFUSED'));

  const badJsonFail = await loadDashboardConfig('/config/dashboard-config.json', async () => ({
    ok: true,
    json: async () => {
      throw new SyntaxError('Unexpected token < in JSON');
    },
  }));
  assert.equal(badJsonFail.valid, false);
  assert.equal(badJsonFail.source, 'fallback');
  assert.ok(badJsonFail.errors[0].includes('Unexpected token'));
});

test('HospitalBookingDashboard: instant input filtering, urgent/conflict filters, double-booking prevention, and conflict resolution', async () => {
  const rawJson = await fs.readFile(CONFIG_PATH, 'utf8');
  const doc = new MockDocument();
  const root = doc.createElement('div');
  doc.body.appendChild(root);

  const dashboard = new HospitalBookingDashboard(root, {
    doc,
    configUrl: '/config/dashboard-config.json',
    fetchImpl: async () => ({
      ok: true,
      json: async () => JSON.parse(rawJson),
    }),
  });

  const initMetrics = await dashboard.init();
  assert.equal(initMetrics.configSource, 'external');
  assert.equal(initMetrics.filterResult.totalScanned, 180);
  assert.equal(dashboard.refs.tbody.children.length, 25);

  // Instant search input event (searchDebounceMs === 0 triggers immediately without timer)
  dashboard.refs.searchInput.value = 'Cardiology';
  dashboard.refs.searchInput.dispatchEvent({
    type: 'input',
    target: dashboard.refs.searchInput,
  });
  assert.equal(dashboard.criteria.query, 'Cardiology');
  assert.ok(dashboard.lastFilterResult.matchedCount > 0);
  assert.ok(dashboard.lastFilterResult.matchedCount < 180);

  // Urgent-slot filtering
  dashboard.resetFilters();
  const urgentRes = dashboard.setFilter({ urgentOnly: true });
  assert.ok(urgentRes.filterResult.matchedCount > 0);
  assert.equal(
    urgentRes.filterResult.matchedCount,
    urgentRes.filterResult.urgentCount,
  );

  // Conflict filtering on large dataset (10,000 records)
  dashboard.setDatasetScale('large');
  const largeConflictRes = dashboard.setFilter({ conflictsOnly: true });
  assert.ok(largeConflictRes.filterResult.matchedCount > 0);
  assert.ok(largeConflictRes.conflictResult.conflictMs < 200);
  assert.ok(largeConflictRes.filterResult.filterMs < 200);

  // Empty dataset & wrong-type payload safety
  dashboard.setDatasetScale('empty');
  assert.equal(dashboard.refs.tbody.children.length, 0);
  assert.equal(dashboard.refs.emptyState.classList.contains('hidden'), false);

  const badPayloadMetrics = dashboard.setAppointments({ unexpected: 'object' });
  assert.equal(badPayloadMetrics.filterResult.totalScanned, 0);
  assert.equal(dashboard.refs.banner.classList.contains('hidden'), false);

  // Book appointment + upfront double-booking prevention
  dashboard.resetFilters();
  const firstBooking = dashboard.bookAppointment({
    patientName: 'Clara Henderson',
    mrn: 'MRN-554120',
    department: 'Cardiology',
    doctorName: 'Dr. Maya Lin',
    timeSlot: '11:15',
    appointmentType: 'Initial Consultation',
    priority: 'Urgent',
    room: 'C-208',
    notes: 'Follow-up echo',
  });
  assert.equal(firstBooking.success, true);

  // Attempt double-booking the same doctor & room at 11:15
  const doubleBooking = dashboard.bookAppointment({
    patientName: 'Marcus Vance',
    mrn: 'MRN-881200',
    department: 'Cardiology',
    doctorName: 'Dr. Maya Lin',
    timeSlot: '11:15',
    appointmentType: 'Follow-Up',
    room: 'C-208',
  });
  assert.equal(doubleBooking.success, false);
  assert.ok(doubleBooking.conflicts.length >= 2);
  assert.equal(dashboard.appointments.length, 1);

  // Cancelling firstBooking frees the slot so Marcus Vance can book 11:15
  const cancelled = dashboard.updateAppointmentStatus(
    firstBooking.appointment.id,
    'Cancelled',
  );
  assert.equal(cancelled, true);

  const retryBooking = dashboard.bookAppointment({
    patientName: 'Marcus Vance',
    mrn: 'MRN-881200',
    department: 'Cardiology',
    doctorName: 'Dr. Maya Lin',
    timeSlot: '11:15',
    appointmentType: 'Follow-Up',
    room: 'C-208',
  });
  assert.equal(retryBooking.success, true);
  assert.equal(dashboard.appointments.length, 2);

  dashboard.destroy();
});

test('validateBookingInput: rejects wrong-type payloads and out-of-hours slots safely', () => {
  const bad = validateBookingInput('not-an-object', DEFAULT_DASHBOARD_CONFIG);
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length > 0);

  const outOfHours = validateBookingInput(
    {
      patientName: 'Clara Henderson',
      department: 'Cardiology',
      doctorName: 'Dr. Maya Lin',
      timeSlot: '22:00',
      appointmentType: 'Initial Consultation',
    },
    DEFAULT_DASHBOARD_CONFIG,
  );
  assert.equal(outOfHours.valid, false);
  assert.ok(outOfHours.errors.some((e) => e.includes('clinic hours')));

  const badInterval = validateBookingInput(
    {
      patientName: 'Clara Henderson',
      department: 'Cardiology',
      doctorName: 'Dr. Maya Lin',
      timeSlot: '10:07',
      appointmentType: 'Initial Consultation',
    },
    DEFAULT_DASHBOARD_CONFIG,
  );
  assert.equal(badInterval.valid, false);
  assert.ok(badInterval.errors.some((e) => e.includes('15-minute')));
});
