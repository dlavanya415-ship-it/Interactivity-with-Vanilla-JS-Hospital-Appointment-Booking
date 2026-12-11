import { HospitalBookingDashboard } from './dashboard/HospitalBookingDashboard.js';

function bootstrapDashboard() {
  const root = document.getElementById('app');
  if (!root) {
    return;
  }

  const dashboard = new HospitalBookingDashboard(root, {
    configUrl: '/config/dashboard-config.json',
  });

  dashboard.init().catch((err) => {
    const fallbackNotice = document.createElement('div');
    fallbackNotice.className = 'fatal-fallback';
    fallbackNotice.textContent = `Unable to initialize hospital dashboard: ${
      err instanceof Error ? err.message : String(err)
    }`;
    root.textContent = '';
    root.appendChild(fallbackNotice);
  });

  // Expose read-only reference for browser inspection if needed
  window.__hospitalDashboard = dashboard;
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootstrapDashboard);
} else {
  bootstrapDashboard();
}
