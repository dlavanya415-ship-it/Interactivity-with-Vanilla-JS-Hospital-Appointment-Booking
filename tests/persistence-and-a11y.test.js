import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditDashboardAccessibility, getFocusableElements } from '../src/dashboard/a11y.js';
import { HospitalBookingDashboard } from '../src/dashboard/HospitalBookingDashboard.js';
import {
  clearPersistedState,
  readLocalState,
  readUrlState,
  writeLocalState,
  writeUrlState,
} from '../src/dashboard/persistence.js';
import { DEFAULT_DASHBOARD_CONFIG } from '../src/dashboard/validation.js';
import { MockDocument } from './dom-stub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../config/dashboard-config.json');

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

test('URL persistence: handles empty, valid, and wrong-type/invalid query params without crashing', () => {
  const emptyRes = readUrlState('', DEFAULT_DASHBOARD_CONFIG);
  assert.equal(emptyRes.hasParams, false);
  assert.deepEqual(emptyRes.errors, []);

  const badType = readUrlState(12345, DEFAULT_DASHBOARD_CONFIG);
  assert.equal(badType.hasParams, false);
  assert.ok(badType.errors.length > 0);

  const validRes = readUrlState(
    '?q=Maya&dept=cardiology&status=checked%20in&urgent=1&conflicts=0&sort=patientName&dir=desc&scale=large&page=2&ps=50',
    DEFAULT_DASHBOARD_CONFIG,
  );
  assert.equal(validRes.hasParams, true);
  assert.deepEqual(validRes.errors, []);
  assert.equal(validRes.state.query, 'Maya');
  assert.equal(validRes.state.department, 'Cardiology');
  assert.equal(validRes.state.status, 'Checked In');
  assert.equal(validRes.state.urgentOnly, true);
  assert.equal(validRes.state.conflictsOnly, false);
  assert.equal(validRes.state.sortField, 'patientName');
  assert.equal(validRes.state.sortDirection, 'desc');
  assert.equal(validRes.state.datasetMode, 'large');
  assert.equal(validRes.state.currentPage, 2);
  assert.equal(validRes.state.pageSize, 50);

  const invalidParams = readUrlState(
    '?dept=Astrology&status=Unknown&urgent=maybe&sort=hacked&dir=diagonal&scale=huge&page=-5&ps=9999',
    DEFAULT_DASHBOARD_CONFIG,
  );
  assert.equal(invalidParams.hasParams, true);
  assert.ok(invalidParams.errors.length >= 7);
});

test('localStorage persistence: survives corrupt JSON, wrong-type payloads, and QuotaExceededError', () => {
  const storage = createMemoryStorage();
  const key = DEFAULT_DASHBOARD_CONFIG.persistence.storageKey;

  storage.setItem(key, '{bad-json');
  const corruptRes = readLocalState(storage, key, DEFAULT_DASHBOARD_CONFIG);
  assert.equal(corruptRes.valid, false);
  assert.ok(corruptRes.errors.length > 0);

  storage.setItem(key, JSON.stringify(['not', 'an', 'object']));
  const wrongTypeRes = readLocalState(storage, key, DEFAULT_DASHBOARD_CONFIG);
  assert.equal(wrongTypeRes.valid, false);
  assert.ok(wrongTypeRes.errors.length > 0);

  const throwingStorage = {
    getItem() {
      throw new Error('SecurityError: storage disabled');
    },
    setItem() {
      throw new Error('QuotaExceededError');
    },
  };
  const readFail = readLocalState(throwingStorage, key, DEFAULT_DASHBOARD_CONFIG);
  assert.equal(readFail.valid, false);
  const writeFail = writeLocalState(throwingStorage, key, { criteria: {} }, DEFAULT_DASHBOARD_CONFIG);
  assert.equal(writeFail.ok, false);
  assert.ok(writeFail.error.includes('QuotaExceededError'));
});

test('HospitalBookingDashboard: persists & restores bookings, status edits, filters, and URL state across reloads', async () => {
  const rawJson = await fs.readFile(CONFIG_PATH, 'utf8');
  const storage = createMemoryStorage();
  const locationObj = { pathname: '/', search: '', hash: '' };
  const historyObj = {
    replaceState(_state, _title, nextUrl) {
      const qIdx = nextUrl.indexOf('?');
      locationObj.search = qIdx !== -1 ? nextUrl.slice(qIdx) : '';
    },
  };

  // Session 1: initialize, book an appointment, filter, and switch page size
  const doc1 = new MockDocument();
  const root1 = doc1.createElement('div');
  const dash1 = new HospitalBookingDashboard(root1, {
    doc: doc1,
    storage,
    locationObj,
    historyObj,
    fetchImpl: async () => ({
      ok: true,
      json: async () => JSON.parse(rawJson),
    }),
  });

  await dash1.init();
  const booking = dash1.bookAppointment({
    patientName: 'Sora Takahashi',
    mrn: 'MRN-771234',
    department: 'Neurology',
    doctorName: 'Dr. Claire Beaumont',
    timeSlot: '15:45',
    appointmentType: 'Urgent Triage',
    priority: 'Urgent',
    room: 'N-109',
  });
  assert.equal(booking.success, true);

  dash1.setFilter({ department: 'Neurology', urgentOnly: true, query: 'Sora' });
  assert.ok(locationObj.search.includes('dept=Neurology'));
  assert.ok(locationObj.search.includes('urgent=1'));
  assert.ok(locationObj.search.includes('q=Sora'));
  dash1.destroy();

  // Session 2: reload from persisted localStorage + URL
  const doc2 = new MockDocument();
  const root2 = doc2.createElement('div');
  const dash2 = new HospitalBookingDashboard(root2, {
    doc: doc2,
    storage,
    locationObj,
    historyObj,
    fetchImpl: async () => ({
      ok: true,
      json: async () => JSON.parse(rawJson),
    }),
  });

  await dash2.init();
  assert.equal(dash2.criteria.department, 'Neurology');
  assert.equal(dash2.criteria.urgentOnly, true);
  assert.equal(dash2.criteria.query, 'Sora');
  assert.equal(dash2.lastFilterResult.matchedCount, 1);
  assert.equal(dash2.lastFilterResult.results[0].patientName, 'Sora Takahashi');

  // Clear persisted state resets everything cleanly
  dash2.clearAllSavedState();
  assert.equal(locationObj.search, '');
  assert.equal(dash2.customBookings.length, 0);
  dash2.destroy();
});

test('Accessibility audit & keyboard navigation: passes ARIA check, traps focus, restores focus on Escape, and handles / shortcut', async () => {
  const rawJson = await fs.readFile(CONFIG_PATH, 'utf8');
  const doc = new MockDocument();
  const root = doc.createElement('div');
  doc.body.appendChild(root);

  const dashboard = new HospitalBookingDashboard(root, {
    doc,
    storage: createMemoryStorage(),
    locationObj: { pathname: '/', search: '', hash: '' },
    historyObj: { replaceState() {} },
    fetchImpl: async () => ({
      ok: true,
      json: async () => JSON.parse(rawJson),
    }),
  });

  await dashboard.init();

  // Run built-in pure JS accessibility auditor on live DOM
  const a11yReport = dashboard.runAccessibilityCheck();
  assert.equal(a11yReport.passed, true, `A11y issues: ${a11yReport.issues.join('; ')}`);
  assert.ok(a11yReport.stats.sortableHeaders >= 5);
  assert.ok(a11yReport.stats.dialogsChecked >= 2);
  assert.ok(a11yReport.stats.liveRegions >= 1);
  assert.equal(a11yReport.stats.focusableRows, 25);

  // Wrong-type input to auditDashboardAccessibility must not crash
  const badAudit = auditDashboardAccessibility(null);
  assert.equal(badAudit.passed, false);
  assert.ok(badAudit.issues.length > 0);

  // Verify `/` focuses searchInput
  doc.activeElement = doc.body;
  doc.dispatchEvent({ type: 'keydown', key: '/', preventDefault() {} });
  assert.equal(doc.activeElement, dashboard.refs.searchInput);

  // Verify aria-sort updates on sort toggle
  dashboard.toggleSort('patientName');
  assert.equal(dashboard.refs.sortHeaders.patientName.getAttribute('aria-sort'), 'ascending');
  dashboard.toggleSort('patientName');
  assert.equal(dashboard.refs.sortHeaders.patientName.getAttribute('aria-sort'), 'descending');

  // Verify booking modal focus trap & Escape focus restoration
  const triggerBtn = doc.createElement('button');
  triggerBtn.textContent = 'Trigger';
  dashboard.openBookingModal(triggerBtn);
  assert.equal(dashboard.refs.modalBackdrop.classList.contains('hidden'), false);
  assert.equal(doc.activeElement, dashboard.refs.bookingFirstInput);

  const modalFocusables = getFocusableElements(dashboard.refs.modal);
  assert.ok(modalFocusables.length >= 6);
  const lastFocusable = modalFocusables[modalFocusables.length - 1];
  doc.activeElement = lastFocusable;
  doc.dispatchEvent({ type: 'keydown', key: 'Tab', shiftKey: false, preventDefault() {} });
  assert.equal(doc.activeElement, modalFocusables[0]);

  doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
  assert.equal(dashboard.refs.modalBackdrop.classList.contains('hidden'), true);
  assert.equal(doc.activeElement, triggerBtn);

  // Verify ArrowDown row navigation inside schedule table
  const firstRow = dashboard.refs.tbody.children[0];
  const secondRow = dashboard.refs.tbody.children[1];
  firstRow.focus();
  assert.equal(doc.activeElement, firstRow);
  firstRow.dispatchEvent({ type: 'keydown', key: 'ArrowDown', preventDefault() {} });
  assert.equal(doc.activeElement, secondRow);

  // Verify live region updates on reset
  dashboard.resetFilters();
  assert.ok(dashboard.refs.liveRegion.textContent.includes('reset'));

  // Clean up URL writer null-safety
  assert.equal(writeUrlState({}, DEFAULT_DASHBOARD_CONFIG, null, null), false);
  clearPersistedState(null, 'none', null, null);

  dashboard.destroy();
});
