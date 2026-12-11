# Meridian Clinical Ops — Hospital Appointment Booking Dashboard

A zero-library, pure Vanilla JavaScript interactive hospital appointment scheduling dashboard featuring **URL and `localStorage` state persistence**, **keyboard/ARIA accessibility hardening with a built-in DOM auditor**, **instant filter updates**, **double-booking/slot-conflict detection**, **urgent-slot filtering**, externalized JSON configuration (`config/dashboard-config.json`), upfront input validation with non-crashing fallbacks, and strict millisecond timing budgets.

## Architecture Overview

- **Zero Runtime Libraries**: `src/main.js` and `src/dashboard/*` use only native Web APIs (`document.createElement`, `DocumentFragment`, `textContent`, `URLSearchParams`, `history.replaceState`, `localStorage`, `fetch`, `performance.now()`) and pure CSS (`src/styles.css`). No UI frameworks, CSS libraries, or external test runners are loaded at runtime.
- **Controller (`HospitalBookingDashboard`)**: Manages external JSON config loading, state persistence across reloads (`URL` query string + `localStorage`), dataset scaling (`Standard 180`, `Large 10,000`, `Empty 0`), instant (`0 ms` debounce) search, department/status/visit-type/urgent/conflict filtering, `aria-sort` column sorting, pagination, upfront double-booking prevention in the booking modal, status updates, and formula-safe CSV export.
- **State Persistence (`src/dashboard/persistence.js`)**: Synchronizes active filters (`q`, `dept`, `status`, `type`, `urgent`, `conflicts`, `sort`, `dir`, `scale`, `page`) to the URL via `history.replaceState` and persists dataset scale, filter preferences, newly booked appointments, and status overrides to `localStorage` under `persistence.storageKey`. Rejects corrupt JSON, wrong-type payloads, and `QuotaExceededError` safely without crashing, and supports one-click **Reset Saved State**.
- **Accessibility & Keyboard Navigation (`src/dashboard/a11y.js`)**: Provides a keyboard `.skip-link`, `aria-live="polite"` status announcements, `aria-sort` table column headers, `aria-selected` department tabs, `aria-modal="true"` dialogs with `Tab`/`Shift+Tab` focus trapping, `Escape` focus restoration to the triggering control, `/` quick-search shortcut, `ArrowUp`/`ArrowDown` table row navigation, and `auditDashboardAccessibility()` for zero-dependency WCAG/ARIA DOM verification.
- **Filtering Engine (`filterAppointmentsTimed`)**: Performs single-pass O(N) filtering across text search, clinical department, status, visit type, `urgentOnly`, and `conflictsOnly` while tallying contextual counts and measuring execution duration via `performance.now()`.
- **Conflict & Urgency Engine (`detectSlotConflictsTimed`, `checkBookingConflict`, `isUrgentAppointment`)**: Detects physician double-bookings, room overlaps, and patient double-bookings across active appointments in O(N) time using Map buckets, bitmask flags, cached lowercase lookups, and bounded shared peer previews, enforces upfront conflict checks before confirming new bookings, and classifies urgent slots strictly from externalized `slotRules`.
- **External Configuration (`config/dashboard-config.json`)**: Externalizes facility metadata, filter/debounce behavior, `persistence` settings, `slotRules`, and stricter `timingBudgets`. Validated upfront via `validateDashboardConfig()`; malformed JSON, HTTP failures, or wrong-type fields fall back cleanly to `DEFAULT_DASHBOARD_CONFIG` with a dismissible warning banner and zero crashes.

## Measured Execution & Render Timings

Timings below were measured by running `npm run benchmark` (`scripts/benchmark.mjs`) on **Node.js v22.23.5** across 15 iterations per scenario (median reported in milliseconds) using `performance.now()` and `MockDocument` `DocumentFragment` DOM batching:

| Scenario | Records | Matched | Conflict Scan (`ms`) | Filter (`ms`) | DOM Render (`ms`) | Instant Interaction (`ms`) | Cold Load (`ms`) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Empty Dataset | 0 | 0 | 0.009 ms | 0.010 ms | 0.386 ms | 0.396 ms | 0.405 ms |
| Standard Dataset | 180 | 7 | 0.383 ms | 0.172 ms | 0.669 ms | 0.841 ms | 1.224 ms |
| Large Dataset (urgent + conflict) | 10,000 | 870 | 17.717 ms | 2.581 ms | 0.669 ms | 3.250 ms | 20.967 ms |
| Stress Dataset (multi-filter + conflict) | 50,000 | 4,738 | 121.797 ms | 45.512 ms | 0.744 ms | 46.256 ms | 168.053 ms |

- **Instant Interaction** = `Filter + DOM Render` when conflict buckets are cached for the active unmutated dataset (live typing, sorting, urgent-slot toggle, conflict toggle, department/status tabs). On `10,000` records, every tightened timing budget passes with headroom:
  - Filter: `2.581 ms` vs `10 ms` budget (`filterMaxMs`)
  - DOM Render: `0.669 ms` vs `15 ms` budget (`renderMaxMs`)
  - Conflict Scan: `17.717 ms` vs `25 ms` budget (`conflictDetectionMaxMs`)
  - Instant Interaction: `3.250 ms` vs `25 ms` budget (`totalInteractionMaxMs`)
  - Cold Load: `20.967 ms` vs `45 ms` budget (`coldLoadMaxMs`)
- **Cold Load** = `Conflict Scan + Filter + DOM Render` when loading a new dataset or mutating appointments (booking or changing status).
- Click **Run Suite** inside the **Browser Execution Benchmark** panel of the live dashboard to measure real browser timings directly on your machine.

## Engineering & Design Notes

1. **Instant Filtering & Cached Conflict Scanning**: `searchDebounceMs` defaults to `0` for synchronous per-keystroke filtering. `HospitalBookingDashboard` caches `lastConflictResult` via `_conflictsDirty` and recomputes `detectSlotConflictsTimed` only when records are added, replaced, or have their status updated—keeping 10,000-record live search interactions at ~`3.25 ms`.
2. **Zero-Copy Conflict Buckets & Bitmasks**: `detectSlotConflictsTimed()` eliminates intermediate map copies and per-record lowercase allocations, writing bitmask flags (`1`/`2`/`4`) directly to `conflictById` with shared bounded peer previews (`<= 6` IDs) so `10,000` records scan in `17.717 ms`.
3. **Pre-Compiled `slotRules` Lookup Sets**: `compileSlotRules()` pre-builds lowercase `Set` structures once per scan instead of allocating sets per appointment record, keeping `isUrgentWithCompiled()` O(1) across 10,000–50,000 rows.
4. **Resilient URL & Storage Persistence**: URL params take precedence over `localStorage` filters while user bookings and status overrides merge cleanly onto generated datasets (`Standard` / `Large`). All storage reads/writes catch security/quota exceptions and sanitize arbitrary or corrupted values through `validateFilterCriteria` and `validateBookingInput`.
5. **Keyboard & Screen-Reader Ergonomics**: Modal and drawer dialogs trap `Tab` focus and restore focus to the opener on `Escape`; table rows support `ArrowUp`/`ArrowDown` keyboard focus traversal and `Enter`/`Space` inspection; filter/booking updates announce counts to `aria-live="polite"`.
6. **Constant-Time Paginated DOM & XSS Safety**: `renderTableRows()` slices matched results to `pageSize` (capped at `maxPageSize`) and inserts nodes in a single `DocumentFragment` pass using `document.createElement` + `.textContent` (zero `innerHTML` interpolation), while CSV export neutralizes formula injection prefixes.

## External Configuration (`config/dashboard-config.json`)

| Key / Section | Description |
| --- | --- |
| `searchDebounceMs` | `0` for instant filter updates on every input event (configurable `0..2000`) |
| `timingBudgets` | `filterMaxMs` (`10`), `renderMaxMs` (`15`), `conflictDetectionMaxMs` (`25`), `totalInteractionMaxMs` (`25`), `coldLoadMaxMs` (`45`) |
| `persistence` | `storageKey` (`mrmc_hospital_dashboard_v1`), `syncUrl` (`true`), `syncLocalStorage` (`true`), `maxSavedBookings` (`500`) |
| `slotRules` | `slotIntervalMinutes` (`15`), `clinicStartHour` (`8`), `clinicEndHour` (`19`), `maxBookingsPerDoctorSlot` (`1`), `maxBookingsPerRoomSlot` (`1`), `allowSamePatientDoubleBooking` (`false`), `inactiveStatuses`, `urgentDepartments`, `urgentAppointmentTypes`, `urgentWaitThresholdMinutes` (`20`) |
| `departments`, `statuses`, `appointmentTypes` | Allowed clinical taxonomies validated upfront on load |

## Running Locally & CI

- **Start development server (port 3000):**
  ```bash
  npm run dev
  ```
- **Run automated test suite (Node native `node:test`, 21 tests across empty, large, conflict, persistence, accessibility, and wrong-type cases):**
  ```bash
  npm test
  ```
- **Run timing benchmarks:**
  ```bash
  npm run benchmark
  ```
- **Typecheck & build production bundle:**
  ```bash
  npm run lint && npm run build
  ```

Automated tests, typechecking, benchmarks, and production builds run automatically on every `push` and `pull_request` via `.github/workflows/ci.yml`.
