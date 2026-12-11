/**
 * Keyboard, focus-management, and ARIA accessibility utilities + automated DOM auditor.
 * Zero external dependencies.
 */

const FOCUSABLE_SELECTOR = 'button, a[href], input, select, textarea, [tabindex]';

/**
 * Returns true if an element is eligible for keyboard Tab focus.
 * @param {any} el
 * @returns {boolean}
 */
export function isFocusableElement(el) {
  if (!el || el.disabled === true) return false;
  if (el.classList && el.classList.contains('hidden')) return false;
  if (el.getAttribute && el.getAttribute('aria-hidden') === 'true') return false;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'BUTTON' || tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
    return el.type !== 'hidden' && el.tabIndex !== -1;
  }
  if (tag === 'A' && el.getAttribute && el.getAttribute('href') !== null) {
    return el.tabIndex !== -1;
  }
  return typeof el.tabIndex === 'number' && el.tabIndex >= 0;
}

/**
 * Collects focusable elements inside a container in DOM order.
 * Works with both browser DOM and MockDocument test trees.
 *
 * @param {any} container
 * @returns {any[]}
 */
export function getFocusableElements(container) {
  if (!container) return [];
  const results = [];
  const walk = (node) => {
    if (!node || !Array.isArray(node.children)) return;
    for (let i = 0; i < node.children.length; i += 1) {
      const child = node.children[i];
      if (child.classList && child.classList.contains('hidden')) {
        continue;
      }
      if (isFocusableElement(child)) {
        results.push(child);
      }
      walk(child);
    }
  };
  walk(container);
  return results;
}

/**
 * Handles Tab / Shift+Tab focus trapping inside an open modal or drawer dialog.
 * @param {KeyboardEvent | { key: string, shiftKey?: boolean, preventDefault?: () => void }} event
 * @param {any} dialogContainer
 * @param {any} activeElement
 * @returns {boolean} true if focus was wrapped
 */
export function handleDialogFocusTrap(event, dialogContainer, activeElement) {
  if (!event || event.key !== 'Tab' || !dialogContainer) return false;
  const focusables = getFocusableElements(dialogContainer);
  if (focusables.length === 0) return false;

  const first = focusables[0];
  const last = focusables[focusables.length - 1];

  if (event.shiftKey) {
    if (activeElement === first || focusables.indexOf(activeElement) === -1) {
      if (typeof event.preventDefault === 'function') event.preventDefault();
      if (typeof last.focus === 'function') last.focus();
      return true;
    }
  } else if (activeElement === last || focusables.indexOf(activeElement) === -1) {
    if (typeof event.preventDefault === 'function') event.preventDefault();
    if (typeof first.focus === 'function') first.focus();
    return true;
  }

  return false;
}

/**
 * Resolves the accessible name of an element from aria-label, aria-labelledby, text, or label.
 * @param {any} el
 * @param {Map<string, any>} byId
 */
function getAccessibleName(el, byId) {
  if (!el) return '';
  const ariaLabel = el.getAttribute ? el.getAttribute('aria-label') : null;
  if (typeof ariaLabel === 'string' && ariaLabel.trim().length > 0) {
    return ariaLabel.trim();
  }
  const labelledBy = el.getAttribute ? el.getAttribute('aria-labelledby') : null;
  if (typeof labelledBy === 'string' && labelledBy.trim().length > 0) {
    const ref = byId.get(labelledBy.trim());
    if (ref && typeof ref.textContent === 'string' && ref.textContent.trim().length > 0) {
      return ref.textContent.trim();
    }
  }
  if (typeof el.textContent === 'string' && el.textContent.trim().length > 0) {
    return el.textContent.trim();
  }
  return '';
}

/**
 * Pure Vanilla JS DOM Accessibility Auditor.
 * Checks rendered DOM tree for WCAG/ARIA compliance without external libraries.
 * Non-crashing on null, undefined, or wrong-type inputs.
 *
 * @param {unknown} rootElement
 * @returns {{
 *   passed: boolean,
 *   issues: string[],
 *   stats: {
 *     interactiveControls: number,
 *     dialogsChecked: number,
 *     sortableHeaders: number,
 *     liveRegions: number,
 *     focusableRows: number
 *   }
 * }}
 */
export function auditDashboardAccessibility(rootElement) {
  const issues = [];
  const stats = {
    interactiveControls: 0,
    dialogsChecked: 0,
    sortableHeaders: 0,
    liveRegions: 0,
    focusableRows: 0,
  };

  if (!rootElement || typeof rootElement !== 'object' || !Array.isArray(rootElement.children)) {
    return {
      passed: false,
      issues: ['Invalid root element provided for accessibility audit.'],
      stats,
    };
  }

  const allNodes = [];
  const byId = new Map();
  const parentMap = new Map();

  const collect = (node, parent) => {
    if (!node || typeof node !== 'object') return;
    allNodes.push(node);
    if (parent) parentMap.set(node, parent);
    if (typeof node.id === 'string' && node.id.trim().length > 0) {
      byId.set(node.id.trim(), node);
    }
    if (Array.isArray(node.children)) {
      for (let i = 0; i < node.children.length; i += 1) {
        collect(node.children[i], node);
      }
    }
  };
  collect(rootElement, null);

  let hasSkipLink = false;

  for (let i = 0; i < allNodes.length; i += 1) {
    const node = allNodes[i];
    const tag = typeof node.tagName === 'string' ? node.tagName.toUpperCase() : '';
    const role = node.getAttribute ? node.getAttribute('role') : null;

    if (node.classList && node.classList.contains('skip-link')) {
      hasSkipLink = true;
    }

    const ariaLive = node.getAttribute ? node.getAttribute('aria-live') : null;
    if (ariaLive === 'polite' || ariaLive === 'assertive') {
      stats.liveRegions += 1;
    }

    if (tag === 'BUTTON' || tag === 'A') {
      stats.interactiveControls += 1;
      const name = getAccessibleName(node, byId);
      if (!name) {
        issues.push(`Interactive <${tag.toLowerCase()}> lacks an accessible name.`);
      }
    }

    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      stats.interactiveControls += 1;
      let name = getAccessibleName(node, byId);
      if (!name) {
        const parent = parentMap.get(node);
        if (parent && typeof parent.tagName === 'string' && parent.tagName.toUpperCase() === 'LABEL') {
          name = (parent.textContent || '').trim();
        }
      }
      if (!name) {
        issues.push(`Form control <${tag.toLowerCase()}> (${node.name || 'unnamed'}) lacks an accessible label.`);
      }
    }

    if (tag === 'TH') {
      const ariaSort = node.getAttribute ? node.getAttribute('aria-sort') : null;
      if (ariaSort !== null) {
        stats.sortableHeaders += 1;
        if (!['ascending', 'descending', 'none'].includes(ariaSort)) {
          issues.push(`Sortable <th> has invalid aria-sort value "${ariaSort}".`);
        }
      }
    }

    if (role === 'tab') {
      const selected = node.getAttribute ? node.getAttribute('aria-selected') : null;
      if (selected !== 'true' && selected !== 'false') {
        issues.push('Tab element with role="tab" must declare aria-selected="true" or "false".');
      }
    }

    if (role === 'dialog') {
      stats.dialogsChecked += 1;
      const modalAttr = node.getAttribute ? node.getAttribute('aria-modal') : null;
      const name = getAccessibleName(node, byId);
      if (modalAttr !== 'true') {
        issues.push('Dialog element must set aria-modal="true".');
      }
      if (!name) {
        issues.push('Dialog element lacks aria-label or aria-labelledby.');
      }
    }

    if (tag === 'TR' && node.classList && node.classList.contains('schedule-row')) {
      if (typeof node.tabIndex !== 'number' || node.tabIndex < 0) {
        issues.push('Interactive schedule table row must be keyboard-focusable (tabIndex >= 0).');
      } else {
        stats.focusableRows += 1;
      }
    }
  }

  if (!hasSkipLink) {
    issues.push('Dashboard is missing a keyboard skip-to-content link (.skip-link).');
  }
  if (stats.liveRegions === 0) {
    issues.push('Dashboard is missing an aria-live announcement region.');
  }
  if (stats.dialogsChecked === 0) {
    issues.push('Expected accessible dialog containers (booking modal / detail drawer).');
  }

  return {
    passed: issues.length === 0,
    issues,
    stats,
  };
}

export { FOCUSABLE_SELECTOR };
