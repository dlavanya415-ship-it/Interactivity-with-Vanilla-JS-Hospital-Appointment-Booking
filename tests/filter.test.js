import test from 'node:test';
import assert from 'node:assert/strict';
import { filterAppointmentsTimed } from '../src/dashboard/filter.js';
import { generateAppointmentsDataset } from '../src/dashboard/data.js';
import { isUrgentAppointment } from '../src/dashboard/conflicts.js';
import { DEFAULT_DASHBOARD_CONFIG } from '../src/dashboard/validation.js';

test('filterAppointmentsTimed: handles empty dataset gracefully', () => {
  const result = filterAppointmentsTimed([], {
    query: 'Cardiology',
    department: 'Cardiology',
    status: 'Confirmed',
    urgentOnly: true,
    conflictsOnly: true,
  });

  assert.deepEqual(result.results, []);
  assert.equal(result.totalScanned, 0);
  assert.equal(result.matchedCount, 0);
  assert.equal(result.urgentCount, 0);
  assert.equal(result.conflictCount, 0);
  assert.equal(result.rejectedCount, 0);
  assert.deepEqual(result.validationErrors, []);
  assert.equal(typeof result.filterMs, 'number');
  assert.ok(result.filterMs >= 0);
});

test('filterAppointmentsTimed: handles empty filter criteria and zero-match queries', () => {
  const dataset = generateAppointmentsDataset(50, DEFAULT_DASHBOARD_CONFIG);

  const allRes = filterAppointmentsTimed(dataset, {});
  assert.equal(allRes.totalScanned, 50);
  assert.equal(allRes.matchedCount, 50);
  assert.deepEqual(allRes.validationErrors, []);

  const noMatch = filterAppointmentsTimed(dataset, {
    query: 'NON_EXISTENT_PATIENT_XYZ_99999',
  });
  assert.equal(noMatch.totalScanned, 50);
  assert.equal(noMatch.matchedCount, 0);
  assert.deepEqual(noMatch.results, []);
});

test('filterAppointmentsTimed: supports urgentOnly and conflictsOnly filtering accurately', () => {
  const dataset = generateAppointmentsDataset(180, DEFAULT_DASHBOARD_CONFIG);

  const urgentRes = filterAppointmentsTimed(
    dataset,
    { urgentOnly: true },
    { slotRules: DEFAULT_DASHBOARD_CONFIG.slotRules },
  );
  assert.ok(urgentRes.matchedCount > 0);
  assert.equal(urgentRes.matchedCount, urgentRes.urgentCount);
  for (const row of urgentRes.results) {
    assert.equal(isUrgentAppointment(row, DEFAULT_DASHBOARD_CONFIG.slotRules), true);
  }

  const conflictRes = filterAppointmentsTimed(
    dataset,
    { conflictsOnly: true },
    { slotRules: DEFAULT_DASHBOARD_CONFIG.slotRules },
  );
  assert.ok(conflictRes.matchedCount > 0);
  assert.equal(conflictRes.matchedCount, conflictRes.conflictCount);
  for (const row of conflictRes.results) {
    assert.ok(conflictRes.conflictById[row.id]);
  }
});

test('filterAppointmentsTimed: handles very large datasets (10,000 and 50,000 records) cleanly and fast', () => {
  const large10k = generateAppointmentsDataset(10000, DEFAULT_DASHBOARD_CONFIG);
  const res10k = filterAppointmentsTimed(large10k, {
    query: 'lin',
    department: 'Cardiology',
    status: 'Confirmed',
    sortField: 'timeSlot',
    sortDirection: 'asc',
  });

  assert.equal(res10k.totalScanned, 10000);
  assert.ok(res10k.matchedCount > 0);
  assert.ok(res10k.filterMs < 250, `Expected < 250ms, got ${res10k.filterMs}ms`);
  for (let i = 0; i < res10k.results.length; i += 1) {
    const row = res10k.results[i];
    assert.equal(row.department, 'Cardiology');
    assert.equal(row.status, 'Confirmed');
    if (i > 0) {
      assert.ok(res10k.results[i - 1].timeSlot <= row.timeSlot);
    }
  }

  const huge50k = generateAppointmentsDataset(50000, DEFAULT_DASHBOARD_CONFIG);
  const res50k = filterAppointmentsTimed(huge50k, {
    query: 'Dr.',
    department: 'all',
    status: 'Checked In',
    urgentOnly: true,
  });
  assert.equal(res50k.totalScanned, 50000);
  assert.ok(res50k.matchedCount > 0);
  assert.ok(res50k.filterMs < 500, `Expected < 500ms, got ${res50k.filterMs}ms`);
});

test('filterAppointmentsTimed: handles oversized query payload without crashing or ReDoS', () => {
  const dataset = generateAppointmentsDataset(500, DEFAULT_DASHBOARD_CONFIG);
  const oversizedQuery = 'X'.repeat(50000);
  const res = filterAppointmentsTimed(dataset, { query: oversizedQuery });

  assert.equal(res.matchedCount, 0);
  assert.deepEqual(res.results, []);
  assert.equal(res.totalScanned, 500);
  assert.ok(res.filterMs < 150);
});

test('filterAppointmentsTimed: handles wrong-type appointments input without crashing', () => {
  const wrongInputs = [null, undefined, 42, 'not-an-array', { length: 3 }, true];

  for (const badInput of wrongInputs) {
    const res = filterAppointmentsTimed(badInput, { query: 'test' });
    assert.deepEqual(res.results, []);
    assert.equal(res.totalScanned, 0);
    assert.equal(res.matchedCount, 0);
    assert.ok(res.validationErrors.length > 0);
    assert.equal(typeof res.filterMs, 'number');
  }
});

test('filterAppointmentsTimed: skips corrupted elements inside dataset array without crashing', () => {
  const validRow = {
    id: 'APT-00001',
    mrn: 'MRN-111222',
    patientName: 'Elena Rostova',
    department: 'Neurology',
    doctorName: 'Dr. Claire Beaumont',
    appointmentType: 'Initial Consultation',
    status: 'Confirmed',
    timeSlot: '09:15',
    room: 'N-102',
    waitMinutes: 0,
  };

  const mixedPayload = [
    null,
    12345,
    'corrupt-string',
    ['nested', 'array'],
    { id: 'APT-BAD', patientName: 999, department: null, status: false },
    validRow,
  ];

  const res = filterAppointmentsTimed(mixedPayload, { query: 'Elena' });
  assert.equal(res.totalScanned, 1);
  assert.equal(res.rejectedCount, 5);
  assert.equal(res.matchedCount, 1);
  assert.equal(res.results[0].id, 'APT-00001');
  assert.ok(res.validationErrors.length >= 5);
});

test('filterAppointmentsTimed: handles wrong-type criteria object and wrong-type filter fields', () => {
  const dataset = generateAppointmentsDataset(20, DEFAULT_DASHBOARD_CONFIG);

  const badCriteriaContainer = filterAppointmentsTimed(dataset, 'Cardiology');
  assert.deepEqual(badCriteriaContainer.results, []);
  assert.ok(badCriteriaContainer.validationErrors.length > 0);

  const badCriteriaArray = filterAppointmentsTimed(dataset, ['Confirmed']);
  assert.deepEqual(badCriteriaArray.results, []);
  assert.ok(badCriteriaArray.validationErrors.length > 0);

  const badFields = filterAppointmentsTimed(dataset, {
    query: 98765,
    department: ['Cardiology'],
    status: { value: 'Confirmed' },
    appointmentType: false,
    urgentOnly: 'yes',
    conflictsOnly: 123,
    sortField: 123,
    sortDirection: 'diagonal',
  });
  assert.equal(badFields.totalScanned, 20);
  assert.equal(badFields.matchedCount, 20);
  assert.ok(badFields.validationErrors.length >= 8);
});
