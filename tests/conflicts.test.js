import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkBookingConflict,
  detectSlotConflictsTimed,
  isUrgentAppointment,
} from '../src/dashboard/conflicts.js';
import { generateAppointmentsDataset } from '../src/dashboard/data.js';
import { DEFAULT_DASHBOARD_CONFIG, DEFAULT_SLOT_RULES } from '../src/dashboard/validation.js';

test('detectSlotConflictsTimed: handles empty dataset and zero-conflict schedule', () => {
  const emptyRes = detectSlotConflictsTimed([], DEFAULT_SLOT_RULES);
  assert.equal(emptyRes.conflictCount, 0);
  assert.deepEqual(emptyRes.validationErrors, []);
  assert.ok(emptyRes.conflictMs >= 0);

  const cleanSchedule = [
    {
      id: 'APT-00001',
      mrn: 'MRN-100001',
      patientName: 'Alice Vance',
      doctorName: 'Dr. Maya Lin',
      room: 'C-101',
      date: '2026-12-11',
      timeSlot: '09:00',
      status: 'Confirmed',
    },
    {
      id: 'APT-00002',
      mrn: 'MRN-100002',
      patientName: 'Marcus Chen',
      doctorName: 'Dr. Maya Lin',
      room: 'C-101',
      date: '2026-12-11',
      timeSlot: '09:15',
      status: 'Confirmed',
    },
  ];
  const cleanRes = detectSlotConflictsTimed(cleanSchedule, DEFAULT_SLOT_RULES);
  assert.equal(cleanRes.conflictCount, 0);
});

test('detectSlotConflictsTimed: detects physician, room, and patient double-bookings while ignoring inactive statuses', () => {
  const schedule = [
    {
      id: 'APT-00001',
      mrn: 'MRN-100001',
      patientName: 'Alice Vance',
      doctorName: 'Dr. Maya Lin',
      room: 'C-101',
      date: '2026-12-11',
      timeSlot: '10:00',
      status: 'Confirmed',
    },
    {
      id: 'APT-00002',
      mrn: 'MRN-100002',
      patientName: 'Bob Patel',
      doctorName: 'Dr. Maya Lin', // Doctor double-booked
      room: 'C-102',
      date: '2026-12-11',
      timeSlot: '10:00',
      status: 'Checked In',
    },
    {
      id: 'APT-00003',
      mrn: 'MRN-100001', // Patient double-booked + room overlap with APT-00001
      patientName: 'Alice Vance',
      doctorName: 'Dr. Robert Sterling',
      room: 'C-101',
      date: '2026-12-11',
      timeSlot: '10:00',
      status: 'Pending',
    },
    {
      id: 'APT-00004',
      mrn: 'MRN-100004',
      patientName: 'Cancelled Patient',
      doctorName: 'Dr. Maya Lin',
      room: 'C-101',
      date: '2026-12-11',
      timeSlot: '10:00',
      status: 'Cancelled', // Inactive status must NOT trigger conflict
    },
  ];

  const res = detectSlotConflictsTimed(schedule, DEFAULT_SLOT_RULES);
  assert.equal(res.conflictCount, 3);
  assert.equal(res.conflictById['APT-00004'], undefined);
  assert.ok(res.conflictById['APT-00001'].types.includes('doctor-slot'));
  assert.ok(res.conflictById['APT-00001'].types.includes('room-slot'));
  assert.ok(res.conflictById['APT-00001'].types.includes('patient-slot'));
  assert.ok(res.conflictById['APT-00002'].peerIds.includes('APT-00001'));
});

test('detectSlotConflictsTimed: processes 10,000 and 50,000 records within tight millisecond budget', () => {
  const data10k = generateAppointmentsDataset(10000, DEFAULT_DASHBOARD_CONFIG);
  const res10k = detectSlotConflictsTimed(data10k, DEFAULT_SLOT_RULES);
  assert.ok(res10k.conflictCount > 0);
  assert.ok(res10k.conflictMs < 200, `Expected < 200ms, got ${res10k.conflictMs}ms`);

  const data50k = generateAppointmentsDataset(50000, DEFAULT_DASHBOARD_CONFIG);
  const res50k = detectSlotConflictsTimed(data50k, DEFAULT_SLOT_RULES);
  assert.ok(res50k.conflictCount > 0);
  assert.ok(res50k.conflictMs < 500, `Expected < 500ms, got ${res50k.conflictMs}ms`);
});

test('detectSlotConflictsTimed & checkBookingConflict & isUrgentAppointment: survive wrong-type inputs', () => {
  for (const bad of [null, undefined, 42, 'invalid', { a: 1 }]) {
    const cRes = detectSlotConflictsTimed(bad, 'wrong-rules');
    assert.equal(cRes.conflictCount, 0);
    assert.ok(cRes.validationErrors.length > 0);

    const bRes = checkBookingConflict(bad, bad, bad);
    assert.equal(bRes.hasConflict, false);
    assert.ok(bRes.validationErrors.length > 0);

    assert.equal(isUrgentAppointment(bad, bad), false);
  }

  assert.equal(
    isUrgentAppointment({ waitMinutes: 'not-a-number', priority: 123 }, DEFAULT_SLOT_RULES),
    false,
  );
  assert.equal(
    isUrgentAppointment({ department: 'Emergency Triage', status: 'Pending' }, DEFAULT_SLOT_RULES),
    true,
  );
  assert.equal(
    isUrgentAppointment({ waitMinutes: 25, status: 'Checked In' }, DEFAULT_SLOT_RULES),
    true,
  );
  assert.equal(
    isUrgentAppointment({ waitMinutes: 35, status: 'Completed' }, DEFAULT_SLOT_RULES),
    false,
  );
});
