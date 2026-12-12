import { createIcons, icons } from 'lucide';
import { getSupabaseCredentials, saveSupabaseCredentials } from './supabase.js';
import { initAuth, signIn, signUp, signOut, getCurrentUser, onAuthStateChanged } from './auth.js';
import {
  fetchPriceRecords,
  fetchMyRecords,
  fetchStandardNameOptions,
  createPriceRecord,
  updatePriceRecord,
  deletePriceRecord,
  getTaxIncludedPrice,
  normalizeStandardNameKey,
  suggestMasterCandidates,
  REPRESENTATIVE_STANDARD_NAMES
} from './records.js';
import { initScanner, setScannerStandardNameOptions } from './components/ReceiptFlyerScanner.js';
import {
  COMMON_UNITS,
  calculatePricePer100g,
  formatUnitPrice,
  formatAmountAndUnit,
  normalizeWeightUnit,
  sortAndEvaluateGroupRecords
} from './utils/unitPrice.js';

let isSignUpMode = false;
let standardNameOptions = {
  masterNames: [...REPRESENTATIVE_STANDARD_NAMES],
  recordNames: [],
  allNames: [...REPRESENTATIVE_STANDARD_NAMES]
};

document.addEventListener('DOMContentLoaded', async () => {
  // 1. Initialize Lucide Icons
  renderIcons();

  // 2. Set default date picker to today
  const today = new Date().toISOString().split('T')[0];
  const dateInput = document.getElementById('confirmed_at');
  if (dateInput) dateInput.value = today;

  // 3. Setup Supabase Config Modal values
  const { url, anonKey, isDemo } = getSupabaseCredentials();
  const cfgUrl = document.getElementById('cfg-url');
  const cfgAnon = document.getElementById('cfg-anon');
  const cfgDemo = document.getElementById('cfg-demo-mode');
  const demoBadge = document.getElementById('demo-indicator');

  if (cfgUrl) cfgUrl.value = url;
  if (cfgAnon) cfgAnon.value = anonKey;
  if (cfgDemo) cfgDemo.checked = isDemo;
  if (demoBadge) demoBadge.style.display = isDemo ? 'inline-block' : 'none';

  // 4. Listen to Auth State
  onAuthStateChanged(async (user) => {
    updateAuthUI(user);
    await refreshStandardNameOptions();
    // Reload views upon auth state change
    loadSearchResults();
    loadMyPostsView();
  });

  await initAuth();

  // 5. Setup Navigation Tabs
  setupTabNavigation();

  // 6. Setup Event Listeners
  setupFormEvents();
  setupSearchEvents();
  setupAuthModalEvents();
  setupEditModalEvents();

  // 7. AI flyer / receipt scanner
  initScanner({
    showToast,
    renderIcons,
    requireLogin: openAuthModal,
    onRegistered: async () => {
      await refreshStandardNameOptions();
      await Promise.all([loadSearchResults(), loadMyPostsView()]);
    }
  });
});

/**
 * Fetch and sync standard_name master + existing options into datalists, selects, and scanner
 */
async function refreshStandardNameOptions() {
  const options = await fetchStandardNameOptions();
  standardNameOptions = {
    masterNames: options.masterNames?.length ? options.masterNames : [...REPRESENTATIVE_STANDARD_NAMES],
    recordNames: options.recordNames || [],
    allNames: options.allNames?.length ? options.allNames : [...REPRESENTATIVE_STANDARD_NAMES]
  };
  setScannerStandardNameOptions(standardNameOptions);
  populateStandardNameUI();
}

function populateStandardNameUI() {
  // 1. Shared <datalist>
  const datalist = document.getElementById('standard-name-options');
  if (datalist) {
    datalist.innerHTML = standardNameOptions.allNames
      .map((name) => `<option value="${escapeHtml(name)}"></option>`)
      .join('');
  }

  // 2. Select dropdowns (manual register & edit modal)
  [
    { selectId: 'standard_name-select', inputId: 'standard_name' },
    { selectId: 'edit-standard_name-select', inputId: 'edit-standard_name' }
  ].forEach(({ selectId, inputId }) => {
    const select = document.getElementById(selectId);
    const input = document.getElementById(inputId);
    if (!select) return;
    const currentKey = normalizeStandardNameKey(input?.value || '');
    const optionsHtml = standardNameOptions.allNames
      .map((name) => {
        const selected = currentKey && normalizeStandardNameKey(name) === currentKey ? ' selected' : '';
        return `<option value="${escapeHtml(name)}"${selected}>${escapeHtml(name)}</option>`;
      })
      .join('');
    select.innerHTML = `<option value="">候補から選択</option>${optionsHtml}`;
  });

  // 3. Refresh quick suggestion chips for manual form & edit modal
  renderFormStandardChips({
    productInputId: 'product_name',
    standardInputId: 'standard_name',
    chipsId: 'manual-standard-chips'
  });
  renderFormStandardChips({
    productInputId: 'edit-product_name',
    standardInputId: 'edit-standard_name',
    chipsId: 'edit-standard-chips'
  });
}

function syncSelectToInput(selectEl, value) {
  if (!selectEl) return;
  const key = normalizeStandardNameKey(value);
  let matched = '';
  for (const opt of selectEl.options) {
    if (opt.value && normalizeStandardNameKey(opt.value) === key) {
      matched = opt.value;
      break;
    }
  }
  selectEl.value = matched;
}

function renderFormStandardChips({ productInputId, standardInputId, chipsId }) {
  const chipsContainer = document.getElementById(chipsId);
  const productInput = document.getElementById(productInputId);
  const standardInput = document.getElementById(standardInputId);
  if (!chipsContainer || !standardInput) return;

  const productVal = (productInput?.value || '').trim();
  const standardVal = (standardInput.value || '').trim();
  const suggestions = suggestMasterCandidates(
    productVal,
    standardVal,
    standardNameOptions.masterNames,
    6
  );

  if (suggestions.length === 0) {
    chipsContainer.style.display = 'none';
    chipsContainer.innerHTML = '';
    return;
  }

  const currentKey = normalizeStandardNameKey(standardVal);
  const buttonsHtml = suggestions
    .map((cand) => {
      const isActive = currentKey && normalizeStandardNameKey(cand) === currentKey;
      return `<button type="button" class="candidate-chip master-candidate ${isActive ? 'active' : ''}" data-value="${escapeHtml(cand)}">${escapeHtml(cand)}</button>`;
    })
    .join('');

  chipsContainer.innerHTML = `
    <span class="candidate-group-label">よく使う候補:</span>
    <div class="candidate-chips-list">${buttonsHtml}</div>
  `;
  chipsContainer.style.display = 'flex';
}

function bindStandardNameHelper({ productInputId, standardInputId, selectId, chipsId }) {
  const productInput = document.getElementById(productInputId);
  const standardInput = document.getElementById(standardInputId);
  const selectEl = document.getElementById(selectId);
  const chipsEl = document.getElementById(chipsId);

  if (selectEl && standardInput) {
    selectEl.addEventListener('change', () => {
      if (selectEl.value) {
        standardInput.value = selectEl.value;
        renderFormStandardChips({ productInputId, standardInputId, chipsId });
      }
    });
  }

  if (standardInput) {
    standardInput.addEventListener('input', () => {
      syncSelectToInput(selectEl, standardInput.value);
      renderFormStandardChips({ productInputId, standardInputId, chipsId });
    });
  }

  if (productInput) {
    productInput.addEventListener('input', () => {
      renderFormStandardChips({ productInputId, standardInputId, chipsId });
    });
  }

  if (chipsEl && standardInput) {
    chipsEl.addEventListener('click', (e) => {
      const chip = e.target.closest('.candidate-chip');
      if (!chip) return;
      const val = chip.dataset.value || '';
      standardInput.value = val;
      syncSelectToInput(selectEl, val);
      renderFormStandardChips({ productInputId, standardInputId, chipsId });
    });
  }
}

function syncUnitSelectToInput(selectEl, unitValue) {
  if (!selectEl) return;
  const trimmed = String(unitValue ?? '').trim();
  if (!trimmed) {
    selectEl.value = '';
    return;
  }
  const weightUnit = normalizeWeightUnit(trimmed);
  if (weightUnit) {
    selectEl.value = weightUnit;
    return;
  }
  const matched = COMMON_UNITS.find((u) => u === trimmed || u.toLowerCase() === trimmed.toLowerCase());
  selectEl.value = matched || '';
}

function updateFormUnitPricePreview({ priceInputId, amountInputId, unitInputId, previewId }) {
  const previewEl = document.getElementById(previewId);
  if (!previewEl) return;
  const price = document.getElementById(priceInputId)?.value;
  const amount = document.getElementById(amountInputId)?.value;
  const unit = document.getElementById(unitInputId)?.value;
  const per100g = calculatePricePer100g(price, amount, unit);

  if (per100g !== null) {
    previewEl.textContent = `100gあたり 約${formatUnitPrice(per100g)}円`;
    previewEl.style.display = 'inline-flex';
  } else {
    previewEl.textContent = '';
    previewEl.style.display = 'none';
  }
}

function bindAmountUnitHelper({ priceInputId, amountInputId, unitInputId, unitSelectId, previewId }) {
  const priceInput = document.getElementById(priceInputId);
  const amountInput = document.getElementById(amountInputId);
  const unitInput = document.getElementById(unitInputId);
  const unitSelect = document.getElementById(unitSelectId);

  const refresh = () =>
    updateFormUnitPricePreview({ priceInputId, amountInputId, unitInputId, previewId });

  if (unitSelect && unitInput) {
    unitSelect.addEventListener('change', () => {
      unitInput.value = unitSelect.value;
      refresh();
    });
  }

  if (unitInput) {
    unitInput.addEventListener('input', () => {
      syncUnitSelectToInput(unitSelect, unitInput.value);
      refresh();
    });
  }

  if (amountInput) {
    amountInput.addEventListener('input', refresh);
  }

  if (priceInput) {
    priceInput.addEventListener('input', refresh);
  }
}

function renderIcons() {
  createIcons({ icons });
}

/**
 * Show Toast Notification
 */
function showToast(message) {
  const toast = document.getElementById('toast');
  const msgSpan = document.getElementById('toast-message');
  if (toast && msgSpan) {
    msgSpan.textContent = message;
    toast.classList.add('show');
    setTimeout(() => {
      toast.classList.remove('show');
    }, 2800);
  }
}

/**
 * Update Header and Auth UI Elements
 */
function updateAuthUI(user) {
  const authLabel = document.getElementById('auth-btn-label');
  const authModal = document.getElementById('auth-modal');

  if (user) {
    if (authLabel) authLabel.textContent = user.email ? user.email.split('@')[0] : 'マイページ';
    if (authModal && authModal.classList.contains('open') && !document.getElementById('supabase-config-body')?.style.display.includes('block')) {
      authModal.classList.remove('open');
    }
  } else {
    if (authLabel) authLabel.textContent = 'ログイン';
  }
}

/**
 * Navigation Tab Switcher
 */
function setupTabNavigation() {
  const navItems = document.querySelectorAll('.nav-item');
  const viewSections = document.querySelectorAll('.view-section');

  navItems.forEach(item => {
    item.addEventListener('click', () => {
      const targetId = item.dataset.target;

      if (item.id === 'nav-account-btn') {
        const user = getCurrentUser();
        if (user) {
          // If already logged in, prompt logout or config
          openAuthModal();
        } else {
          openAuthModal();
        }
        return;
      }

      const user = getCurrentUser();
      // Auth Guard for Register & MyPosts
      if (!user && (targetId === 'view-register' || targetId === 'view-myposts')) {
        showToast('閲覧・投稿にはログインが必要です');
        openAuthModal();
        return;
      }

      navItems.forEach(n => n.classList.remove('active'));
      item.classList.add('active');

      viewSections.forEach(sec => {
        if (sec.id === targetId) {
          sec.classList.add('active');
        } else {
          sec.classList.remove('active');
        }
      });

      if (targetId === 'view-search') loadSearchResults();
      if (targetId === 'view-register') refreshStandardNameOptions();
      if (targetId === 'view-myposts') loadMyPostsView();
    });
  });
}

/**
 * Search & Compare View Renderer
 */
async function loadSearchResults() {
  const container = document.getElementById('search-results-container');
  const searchInput = document.getElementById('search-input');
  if (!container) return;

  const query = searchInput ? searchInput.value : '';
  container.innerHTML = '<div style="text-align:center; padding: 40px; color: var(--text-muted);">読み込み中...</div>';

  const user = getCurrentUser();
  if (!user) {
    container.innerHTML = `
      <div class="empty-state">
        <i data-lucide="lock" style="width: 48px; height: 48px;"></i>
        <h3 style="margin-bottom: 8px; color: var(--text-main);">ログインが必要です</h3>
        <p style="margin-bottom: 16px;">価格データの閲覧および店舗比較を行うにはログインが必要です。</p>
        <button id="search-login-btn" class="btn-primary" style="max-width: 220px; margin: 0 auto;">
          <i data-lucide="log-in"></i> ログイン / 新規登録
        </button>
      </div>
    `;
    renderIcons();
    document.getElementById('search-login-btn')?.addEventListener('click', openAuthModal);
    return;
  }

  const { data: records, error } = await fetchPriceRecords(query);

  if (error) {
    container.innerHTML = `<div class="empty-state"><p style="color: var(--sale-red);">エラー: ${error}</p></div>`;
    return;
  }

  if (!records || records.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <i data-lucide="shopping-cart" style="width: 48px; height: 48px;"></i>
        <p>${query ? '該当する価格記録が見つかりませんでした' : '登録された価格データがまだありません'}</p>
      </div>
    `;
    renderIcons();
    return;
  }

  // Group records by normalized standard_name (trim & full-width/half-width normalized)
  const masterDisplayMap = new Map();
  standardNameOptions.masterNames.forEach((name) => {
    const key = normalizeStandardNameKey(name);
    if (key && !masterDisplayMap.has(key)) {
      masterDisplayMap.set(key, name);
    }
  });

  const grouped = new Map();
  records.forEach((rec) => {
    const rawStandard = (rec.standard_name || '').trim();
    const rawProduct = (rec.product_name || '').trim();
    const effectiveStandard = rawStandard || rawProduct || '未分類';
    const groupKey = normalizeStandardNameKey(effectiveStandard);

    if (!grouped.has(groupKey)) {
      grouped.set(groupKey, {
        displayName: masterDisplayMap.get(groupKey) || effectiveStandard,
        hasExplicitStandard: Boolean(rawStandard),
        records: []
      });
    } else {
      const group = grouped.get(groupKey);
      if (!masterDisplayMap.has(groupKey) && !group.hasExplicitStandard && rawStandard) {
        group.displayName = rawStandard;
        group.hasExplicitStandard = true;
      }
    }
    grouped.get(groupKey).records.push(rec);
  });

  let html = '';
  grouped.forEach((group) => {
    const evaluatedGroup = sortAndEvaluateGroupRecords(group.records, getTaxIncludedPrice);
    const isPer100gMode = evaluatedGroup.mode === 'per100g';
    const lowestBadgeText = isPer100gMode
      ? `底値: 100gあたり ¥${formatUnitPrice(evaluatedGroup.lowestValue)} (税込)`
      : `底値: ¥${evaluatedGroup.lowestValue.toLocaleString()} (税込)`;

    html += `
      <div class="comparison-group card">
        <div class="group-title-bar">
          <div class="group-title">
            <i data-lucide="package" style="color: var(--primary);"></i>
            <span>${escapeHtml(group.displayName)}</span>
          </div>
          <span class="lowest-price-badge-header">
            <i data-lucide="crown" style="width: 14px; height: 14px;"></i> ${lowestBadgeText}
          </span>
        </div>
        <div class="records-list">
    `;

    let renderedMixedDivider = false;

    evaluatedGroup.items.forEach(({ record: rec, taxIncPrice, rawPer100g, taxIncPer100g, hasPer100g, isLowest }) => {
      if (isPer100gMode && evaluatedGroup.hasMixedUnits && !hasPer100g && !renderedMixedDivider) {
        renderedMixedDivider = true;
        html += `
          <div class="mixed-unit-divider">
            <span>内容量(g / kg)未登録・他単位の記録（参考表示）</span>
          </div>
        `;
      }

      const amountUnitLabel = formatAmountAndUnit(rec.amount, rec.unit);
      const nonComparableClass = isPer100gMode && !hasPer100g ? 'is-non-comparable' : '';

      const rightPriceHtml = hasPer100g
        ? `
          <div class="price-card-right price-card-right--unit">
            <div class="unit-price-heading">100gあたり</div>
            <div class="price-display">
              ¥${formatUnitPrice(rawPer100g)}
            </div>
            <div class="original-price-note">
              ${rec.price.toLocaleString()}円 / ${escapeHtml(amountUnitLabel)}
            </div>
            <div class="tax-unit">${rec.is_tax_included ? '(税込)' : '(税別)'}</div>
            ${!rec.is_tax_included ? `<div class="tax-calc-note">税込約 ¥${formatUnitPrice(taxIncPer100g)} / 100g</div>` : ''}
          </div>
        `
        : `
          <div class="price-card-right">
            <div class="price-display">
              ¥${rec.price.toLocaleString()}
            </div>
            ${amountUnitLabel ? `<div class="original-price-note">/ ${escapeHtml(amountUnitLabel)}</div>` : ''}
            <div class="tax-unit">${rec.is_tax_included ? '(税込)' : '(税別)'}</div>
            ${!rec.is_tax_included ? `<div class="tax-calc-note">税込約 ¥${taxIncPrice.toLocaleString()}</div>` : ''}
          </div>
        `;

      html += `
        <div class="price-card ${isLowest ? 'is-lowest' : ''} ${nonComparableClass}">
          <div class="price-card-left">
            <div class="store-name-row">
              <span>${escapeHtml(rec.store_name)}</span>
              ${rec.is_sale ? '<span class="sale-tag">特売</span>' : ''}
            </div>
            <div class="record-product-name">
              <i data-lucide="tag" style="width: 12px; height: 12px; flex-shrink: 0;"></i>
              <span>${escapeHtml(rec.product_name)}</span>
              ${amountUnitLabel ? `<span class="record-amount-badge">${escapeHtml(amountUnitLabel)}</span>` : ''}
            </div>
            <div class="record-meta">
              <span><i data-lucide="calendar" style="width: 12px; height: 12px; vertical-align: middle;"></i> ${rec.confirmed_at || '未設定'}</span>
              <span>${rec.is_tax_included ? '税込表記' : '税別表記'}</span>
            </div>
            ${rec.memo ? `<div class="record-memo">${escapeHtml(rec.memo)}</div>` : ''}
          </div>

          ${rightPriceHtml}
        </div>
      `;
    });

    html += `
        </div>
      </div>
    `;
  });

  container.innerHTML = html;
  renderIcons();
}

/**
 * Load My Posts View
 */
async function loadMyPostsView() {
  const container = document.getElementById('myposts-container');
  const countSpan = document.getElementById('myposts-count');
  if (!container) return;

  const user = getCurrentUser();
  if (!user) {
    container.innerHTML = `
      <div class="empty-state">
        <i data-lucide="lock" style="width: 48px; height: 48px;"></i>
        <h3 style="margin-bottom: 8px; color: var(--text-main);">ログインが必要です</h3>
        <p style="margin-bottom: 16px;">マイ投稿の確認・編集を行うにはログインしてください。</p>
        <button id="myposts-login-btn" class="btn-primary" style="max-width: 220px; margin: 0 auto;">
          <i data-lucide="log-in"></i> ログイン
        </button>
      </div>
    `;
    renderIcons();
    document.getElementById('myposts-login-btn')?.addEventListener('click', openAuthModal);
    if (countSpan) countSpan.textContent = '0件';
    return;
  }

  container.innerHTML = '<div style="text-align:center; padding: 40px; color: var(--text-muted);">読み込み中...</div>';

  const { data: records, error } = await fetchMyRecords();

  if (error) {
    container.innerHTML = `<div class="empty-state"><p style="color: var(--sale-red);">エラー: ${error}</p></div>`;
    return;
  }

  if (countSpan) countSpan.textContent = `${records.length}件`;

  if (!records || records.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <i data-lucide="edit-3" style="width: 48px; height: 48px;"></i>
        <p>あなたが登録した価格データはまだありません。</p>
      </div>
    `;
    renderIcons();
    return;
  }

  let html = '';
  records.forEach(rec => {
    const taxIncPrice = getTaxIncludedPrice(rec);
    const amountUnitLabel = formatAmountAndUnit(rec.amount, rec.unit);
    const rawPer100g = calculatePricePer100g(rec.price, rec.amount, rec.unit);

    html += `
      <div class="card" style="margin-bottom: 12px; padding: 14px;">
        <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 10px;">
          <div>
            <div style="font-weight: 700; font-size: 1rem; color: var(--text-main); margin-bottom: 4px; display: flex; flex-wrap: wrap; align-items: center; gap: 6px;">
              <span>${escapeHtml(rec.product_name)}</span>
              <span class="standard-name-pill">${escapeHtml((rec.standard_name || '').trim() || rec.product_name)}</span>
              ${amountUnitLabel ? `<span class="record-amount-badge">${escapeHtml(amountUnitLabel)}</span>` : ''}
            </div>
            <div style="font-size: 0.85rem; color: var(--text-muted); display: flex; align-items: center; gap: 6px;">
              <span>${escapeHtml(rec.store_name)}</span>
              ${rec.is_sale ? '<span class="sale-tag">特売</span>' : ''}
            </div>
          </div>
          <div style="text-align: right; flex-shrink: 0;">
            ${
              rawPer100g !== null
                ? `
                  <div class="unit-price-heading">100gあたり</div>
                  <div style="font-size: 1.2rem; font-weight: 800; color: var(--primary);">
                    ¥${formatUnitPrice(rawPer100g)}
                  </div>
                  <div class="original-price-note">${rec.price.toLocaleString()}円 / ${escapeHtml(amountUnitLabel)}</div>
                `
                : `
                  <div style="font-size: 1.25rem; font-weight: 800; color: var(--primary);">
                    ¥${rec.price.toLocaleString()}
                  </div>
                  ${amountUnitLabel ? `<div class="original-price-note">/ ${escapeHtml(amountUnitLabel)}</div>` : ''}
                `
            }
            <div style="font-size: 0.725rem; color: var(--text-muted);">${rec.is_tax_included ? '(税込)' : `(税別 / 税込約¥${taxIncPrice})`}</div>
          </div>
        </div>

        <div style="font-size: 0.75rem; color: var(--text-muted); margin-top: 8px; display: flex; justify-content: space-between; align-items: center;">
          <span>確認日: ${rec.confirmed_at || '未指定'}</span>
          <div class="card-actions">
            <button class="icon-btn edit-post-btn" data-id="${rec.id}">
              <i data-lucide="edit-2" style="width: 14px; height: 14px;"></i>
            </button>
            <button class="icon-btn delete delete-post-btn" data-id="${rec.id}">
              <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
            </button>
          </div>
        </div>
        ${rec.memo ? `<div class="record-memo" style="margin-top: 8px;">${escapeHtml(rec.memo)}</div>` : ''}
      </div>
    `;
  });

  container.innerHTML = html;
  renderIcons();

  // Attach Edit/Delete Listeners
  container.querySelectorAll('.edit-post-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const recId = btn.dataset.id;
      const target = records.find(r => r.id === recId);
      if (target) openEditModal(target);
    });
  });

  container.querySelectorAll('.delete-post-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const recId = btn.dataset.id;
      if (confirm('この投稿を削除してもよろしいですか？')) {
        const { error } = await deletePriceRecord(recId);
        if (error) {
          showToast('削除に失敗しました: ' + error);
        } else {
          showToast('削除しました');
          loadMyPostsView();
          loadSearchResults();
        }
      }
    });
  });
}

/**
 * Setup Forms and Toggles
 */
function setupFormEvents() {
  const recordForm = document.getElementById('record-form');

  bindStandardNameHelper({
    productInputId: 'product_name',
    standardInputId: 'standard_name',
    selectId: 'standard_name-select',
    chipsId: 'manual-standard-chips'
  });

  bindAmountUnitHelper({
    priceInputId: 'price',
    amountInputId: 'amount',
    unitInputId: 'unit',
    unitSelectId: 'unit-select',
    previewId: 'manual-unit-price-preview'
  });

  // Toggle Chip behaviors
  const taxToggle = document.getElementById('toggle-tax');
  const taxCheckbox = document.getElementById('is_tax_included');
  if (taxToggle && taxCheckbox) {
    taxToggle.addEventListener('click', () => {
      taxCheckbox.checked = !taxCheckbox.checked;
      taxToggle.classList.toggle('active', taxCheckbox.checked);
    });
  }

  const saleToggle = document.getElementById('toggle-sale');
  const saleCheckbox = document.getElementById('is_sale');
  if (saleToggle && saleCheckbox) {
    saleToggle.addEventListener('click', () => {
      saleCheckbox.checked = !saleCheckbox.checked;
      saleToggle.classList.toggle('active-sale', saleCheckbox.checked);
    });
  }

  // Handle Form Submit
  if (recordForm) {
    recordForm.addEventListener('submit', async (e) => {
      e.preventDefault();

      // Clear previous error messages
      clearFormErrors(['product_name', 'standard_name', 'store_name', 'price', 'amount', 'unit', 'confirmed_at', 'memo']);

      const productName = document.getElementById('product_name').value;
      const standardNameInput = document.getElementById('standard_name').value;
      const formData = {
        product_name: productName,
        standard_name: standardNameInput.trim() || productName.trim(),
        store_name: document.getElementById('store_name').value,
        price: document.getElementById('price').value,
        amount: document.getElementById('amount').value,
        unit: document.getElementById('unit').value,
        is_tax_included: document.getElementById('is_tax_included').checked,
        is_sale: document.getElementById('is_sale').checked,
        confirmed_at: document.getElementById('confirmed_at').value,
        memo: document.getElementById('memo').value
      };

      const result = await createPriceRecord(formData);

      if (result.error) {
        if (result.validationErrors) {
          showFormErrors(result.validationErrors);
        } else {
          showToast(result.error);
        }
        return;
      }

      showToast('価格を正常に登録しました！');

      // Reset form
      recordForm.reset();
      document.getElementById('confirmed_at').value = new Date().toISOString().split('T')[0];
      syncUnitSelectToInput(document.getElementById('unit-select'), '');
      updateFormUnitPricePreview({
        priceInputId: 'price',
        amountInputId: 'amount',
        unitInputId: 'unit',
        previewId: 'manual-unit-price-preview'
      });
      if (taxToggle && taxCheckbox) {
        taxCheckbox.checked = true;
        taxToggle.classList.add('active');
      }
      if (saleToggle && saleCheckbox) {
        saleCheckbox.checked = false;
        saleToggle.classList.remove('active-sale');
      }
      await refreshStandardNameOptions();

      // Switch to search tab to see updated comparison
      document.querySelector('[data-target="view-search"]')?.click();
    });
  }
}

/**
 * Setup Real-time Search Events
 */
function setupSearchEvents() {
  const searchInput = document.getElementById('search-input');
  const clearBtn = document.getElementById('clear-search');

  if (searchInput) {
    let debounceTimer;
    searchInput.addEventListener('input', () => {
      if (clearBtn) clearBtn.style.display = searchInput.value ? 'block' : 'none';
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        loadSearchResults();
      }, 250);
    });
  }

  if (clearBtn && searchInput) {
    clearBtn.addEventListener('click', () => {
      searchInput.value = '';
      clearBtn.style.display = 'none';
      loadSearchResults();
    });
  }
}

/**
 * Auth & Config Modal Logic
 */
function setupAuthModalEvents() {
  const modal = document.getElementById('auth-modal');
  const closeBtn = document.getElementById('close-auth-modal');
  const authStatusBtn = document.getElementById('auth-status-btn');
  const tabLogin = document.getElementById('tab-login');
  const tabSignUp = document.getElementById('tab-signup');
  const authForm = document.getElementById('auth-form');
  const authSubmitBtn = document.getElementById('auth-submit-btn');

  const toggleCfgBtn = document.getElementById('toggle-supabase-config');
  const cfgBody = document.getElementById('supabase-config-body');
  const saveCfgBtn = document.getElementById('save-config-btn');

  if (authStatusBtn) authStatusBtn.addEventListener('click', openAuthModal);
  if (closeBtn) closeBtn.addEventListener('click', () => modal?.classList.remove('open'));

  if (tabLogin && tabSignUp) {
    tabLogin.addEventListener('click', () => {
      isSignUpMode = false;
      tabLogin.classList.add('active');
      tabSignUp.classList.remove('active');
      if (authSubmitBtn) authSubmitBtn.textContent = 'ログインする';
    });

    tabSignUp.addEventListener('click', () => {
      isSignUpMode = true;
      tabSignUp.classList.add('active');
      tabLogin.classList.remove('active');
      if (authSubmitBtn) authSubmitBtn.textContent = '新規アカウントを登録';
    });
  }

  if (authForm) {
    authForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const email = document.getElementById('auth-email').value;
      const password = document.getElementById('auth-password').value;
      const errEl = document.getElementById('auth-error-msg');
      if (errEl) errEl.textContent = '';

      if (isSignUpMode) {
        const { error } = await signUp(email, password);
        if (error) {
          if (errEl) errEl.textContent = error.message || '登録エラーが発生しました';
        } else {
          showToast('新規登録・ログインしました');
          modal?.classList.remove('open');
        }
      } else {
        const { error } = await signIn(email, password);
        if (error) {
          if (errEl) errEl.textContent = error.message || 'ログインに失敗しました';
        } else {
          showToast('ログインしました');
          modal?.classList.remove('open');
        }
      }
    });
  }

  if (toggleCfgBtn && cfgBody) {
    toggleCfgBtn.addEventListener('click', () => {
      cfgBody.style.display = cfgBody.style.display === 'none' ? 'block' : 'none';
    });
  }

  if (saveCfgBtn) {
    saveCfgBtn.addEventListener('click', () => {
      const url = document.getElementById('cfg-url').value;
      const key = document.getElementById('cfg-anon').value;
      const demo = document.getElementById('cfg-demo-mode').checked;

      saveSupabaseCredentials(url, key, demo);
      showToast('Supabase接続設定を保存しました');

      const demoBadge = document.getElementById('demo-indicator');
      if (demoBadge) demoBadge.style.display = demo ? 'inline-block' : 'none';

      initAuth();
    });
  }
}

function openAuthModal() {
  const modal = document.getElementById('auth-modal');
  const user = getCurrentUser();

  if (user) {
    if (confirm(`現在 ${user.email || 'デモユーザー'} でログイン中です。\nログアウトしますか？`)) {
      signOut();
      showToast('ログアウトしました');
    }
    return;
  }

  if (modal) modal.classList.add('open');
}

/**
 * Edit Record Modal Handlers
 */
function setupEditModalEvents() {
  const editModal = document.getElementById('edit-modal');
  const closeBtn = document.getElementById('close-edit-modal');
  const editForm = document.getElementById('edit-record-form');

  bindStandardNameHelper({
    productInputId: 'edit-product_name',
    standardInputId: 'edit-standard_name',
    selectId: 'edit-standard_name-select',
    chipsId: 'edit-standard-chips'
  });

  bindAmountUnitHelper({
    priceInputId: 'edit-price',
    amountInputId: 'edit-amount',
    unitInputId: 'edit-unit',
    unitSelectId: 'edit-unit-select',
    previewId: 'edit-unit-price-preview'
  });

  const taxToggle = document.getElementById('edit-toggle-tax');
  const taxCheckbox = document.getElementById('edit-is_tax_included');
  if (taxToggle && taxCheckbox) {
    taxToggle.addEventListener('click', () => {
      taxCheckbox.checked = !taxCheckbox.checked;
      taxToggle.classList.toggle('active', taxCheckbox.checked);
    });
  }

  const saleToggle = document.getElementById('edit-toggle-sale');
  const saleCheckbox = document.getElementById('edit-is_sale');
  if (saleToggle && saleCheckbox) {
    saleToggle.addEventListener('click', () => {
      saleCheckbox.checked = !saleCheckbox.checked;
      saleToggle.classList.toggle('active-sale', saleCheckbox.checked);
    });
  }

  if (closeBtn) closeBtn.addEventListener('click', () => editModal?.classList.remove('open'));

  if (editForm) {
    editForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      clearFormErrors(['product_name', 'standard_name', 'store_name', 'price', 'amount', 'unit', 'confirmed_at', 'memo'], 'edit-err-');

      const id = document.getElementById('edit-id').value;
      const productName = document.getElementById('edit-product_name').value;
      const standardNameInput = document.getElementById('edit-standard_name').value;
      const formData = {
        product_name: productName,
        standard_name: standardNameInput.trim() || productName.trim(),
        store_name: document.getElementById('edit-store_name').value,
        price: document.getElementById('edit-price').value,
        amount: document.getElementById('edit-amount').value,
        unit: document.getElementById('edit-unit').value,
        is_tax_included: document.getElementById('edit-is_tax_included').checked,
        is_sale: document.getElementById('edit-is_sale').checked,
        confirmed_at: document.getElementById('edit-confirmed_at').value,
        memo: document.getElementById('edit-memo').value
      };

      const result = await updatePriceRecord(id, formData);

      if (result.error) {
        if (result.validationErrors) {
          showFormErrors(result.validationErrors, 'edit-err-');
        } else {
          showToast(result.error);
        }
        return;
      }

      showToast('価格情報を更新しました');
      editModal?.classList.remove('open');
      await refreshStandardNameOptions();
      loadMyPostsView();
      loadSearchResults();
    });
  }
}

function openEditModal(record) {
  const editModal = document.getElementById('edit-modal');
  if (!editModal) return;

  document.getElementById('edit-id').value = record.id;
  document.getElementById('edit-product_name').value = record.product_name;
  const standardVal = (record.standard_name || '').trim() || record.product_name || '';
  document.getElementById('edit-standard_name').value = standardVal;
  syncSelectToInput(document.getElementById('edit-standard_name-select'), standardVal);
  renderFormStandardChips({
    productInputId: 'edit-product_name',
    standardInputId: 'edit-standard_name',
    chipsId: 'edit-standard-chips'
  });
  document.getElementById('edit-store_name').value = record.store_name;
  document.getElementById('edit-price').value = record.price;
  document.getElementById('edit-amount').value =
    record.amount !== null && record.amount !== undefined ? record.amount : '';
  document.getElementById('edit-unit').value = record.unit || '';
  syncUnitSelectToInput(document.getElementById('edit-unit-select'), record.unit || '');
  updateFormUnitPricePreview({
    priceInputId: 'edit-price',
    amountInputId: 'edit-amount',
    unitInputId: 'edit-unit',
    previewId: 'edit-unit-price-preview'
  });

  const taxCb = document.getElementById('edit-is_tax_included');
  const taxTg = document.getElementById('edit-toggle-tax');
  taxCb.checked = Boolean(record.is_tax_included);
  if (taxTg) taxTg.classList.toggle('active', taxCb.checked);

  const saleCb = document.getElementById('edit-is_sale');
  const saleTg = document.getElementById('edit-toggle-sale');
  saleCb.checked = Boolean(record.is_sale);
  if (saleTg) saleTg.classList.toggle('active-sale', saleCb.checked);

  document.getElementById('edit-confirmed_at').value = record.confirmed_at || new Date().toISOString().split('T')[0];
  document.getElementById('edit-memo').value = record.memo || '';

  editModal.classList.add('open');
}

/**
 * Form Helper Utilities
 */
function clearFormErrors(fields, prefix = 'err-') {
  fields.forEach(f => {
    const el = document.getElementById(prefix + f);
    if (el) el.textContent = '';
  });
}

function showFormErrors(errors, prefix = 'err-') {
  Object.keys(errors).forEach(key => {
    const el = document.getElementById(prefix + key);
    if (el) el.textContent = errors[key];
  });
}

function escapeHtml(str) {
  if (!str) return '';
  return str.replace(/[&<>"']/g, m => {
    return {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    }[m];
  });
}
