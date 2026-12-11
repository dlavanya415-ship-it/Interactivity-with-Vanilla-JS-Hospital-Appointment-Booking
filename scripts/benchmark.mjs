import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { detectSlotConflictsTimed } from '../src/dashboard/conflicts.js';
import { generateAppointmentsDataset } from '../src/dashboard/data.js';
import { filterAppointmentsTimed } from '../src/dashboard/filter.js';
import { validateDashboardConfig } from '../src/dashboard/validation.js';
import { HospitalBookingDashboard } from '../src/dashboard/HospitalBookingDashboard.js';
import { MockDocument } from '../tests/dom-stub.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = path.resolve(__dirname, '../config/dashboard-config.json');

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[mid - 1] + sorted[mid]) / 2
    : sorted[mid];
}

async function runBenchmarks() {
  const rawConfig = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  const { config } = validateDashboardConfig(rawConfig);

  const scenarios = [
    {
      name: 'Empty Dataset (0 records)',
      count: 0,
      criteria: { query: 'Cardiology', department: 'Cardiology', status: 'Confirmed' },
    },
    {
      name: `Standard Dataset (${config.standardDatasetSize} records)`,
      count: config.standardDatasetSize,
      criteria: { query: 'dr', department: 'Cardiology', status: 'Confirmed' },
    },
    {
      name: `Large Dataset (${config.largeDatasetSize.toLocaleString()} records, urgent-slot + conflict filter)`,
      count: config.largeDatasetSize,
      criteria: { query: 'lin', urgentOnly: true },
    },
    {
      name: 'Stress Dataset (50,000 records, multi-filter + conflict filter)',
      count: 50000,
      criteria: { query: 'dr', department: 'Neurology', conflictsOnly: true },
    },
  ];

  // Warmup V8 JIT
  const warmupData = generateAppointmentsDataset(500, config);
  const warmupConflicts = detectSlotConflictsTimed(warmupData, config.slotRules);
  filterAppointmentsTimed(
    warmupData,
    { query: 'dr', department: 'Cardiology' },
    { slotRules: config.slotRules, conflictById: warmupConflicts.conflictById },
  );

  const results = [];

  for (const scenario of scenarios) {
    const dataset = generateAppointmentsDataset(scenario.count, config);
    const doc = new MockDocument();
    const root = doc.createElement('div');
    const dashboard = new HospitalBookingDashboard(root, {
      doc,
      initialAppointments: dataset,
      fetchImpl: async () => ({
        ok: true,
        json: async () => rawConfig,
      }),
    });

    await dashboard.init();

    const conflictScanTimes = [];
    const instantFilterTimes = [];
    const renderTimes = [];
    let matchedCount = 0;

    const iterations = 15;
    for (let i = 0; i < iterations; i += 1) {
      const conflictRes = detectSlotConflictsTimed(dataset, config.slotRules);
      conflictScanTimes.push(conflictRes.conflictMs);

      const res = dashboard.setFilter(scenario.criteria);
      instantFilterTimes.push(res.filterResult.filterMs);
      renderTimes.push(res.renderMs);
      matchedCount = res.filterResult.matchedCount;
    }

    const medConflict = median(conflictScanTimes);
    const medFilter = median(instantFilterTimes);
    const medRender = median(renderTimes);

    results.push({
      scenario: scenario.name,
      records: scenario.count,
      matched: matchedCount,
      medianConflictScanMs: Number(medConflict.toFixed(3)),
      medianFilterMs: Number(medFilter.toFixed(3)),
      medianRenderMs: Number(medRender.toFixed(3)),
      medianInstantInteractionMs: Number((medFilter + medRender).toFixed(3)),
      medianColdLoadMs: Number((medConflict + medFilter + medRender).toFixed(3)),
    });

    dashboard.destroy();
  }

  console.log(JSON.stringify(results, null, 2));
}

runBenchmarks().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
