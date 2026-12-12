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
  dedupeStandardNames,
  suggestMasterCandidates,
  REPRESENTATIVE_STANDARD_NAMES
} from './records.js';
import {
  initScanner,
  setScannerStandardNameOptions,
  setScannerMasterData
} from './components/ReceiptFlyerScanner.js';
import {
  fetchMasterData,
  filterStoresByQuery,
  filterProductsByCategory,
  findProductInMaster,
  normalizeStoreMatchKey
} from './masters.js';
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
let masterData = {
  categories: [],
  stores: [],
  products: []
};
const formAssistState = {
  manual: {
    selectedCategoryId: '',
    amountAutoFilled: false,
    unitAutoFilled: false
  },
  edit: {
    selectedCategoryId: '',
    amountAutoFilled: false,
    unitAutoFilled: false
  }
};

const FORM_FIELD_CONFIGS = {
  manual: {
    formKey: 'manual',
    categoryContainerId: 'manual-category-filter',
    productInputId: 'product_name',
    standardInputId: 'standard_name',
    standardSelectId: 'standard_name-select',
    standardChipsId: 'manual-standard-chips',
    storeInputId: 'store_name',
    storeSelectId: 'store_name-select',
    storeChipsId: 'manual-store-chips',
    priceInputId: 'price',
    amountInputId: 'amount',
    unitInputId: 'unit',
    unitSelectId: 'unit-select',
    previewId: 'manual-unit-price-preview'
  },
  edit: {
    formKey: 'edit',
    categoryContainerId: 'edit-category-filter',
    productInputId: 'edit-product_name',
    standardInputId: 'edit-standard_name',
    standardSelectId: 'edit-standard_name-select',
    standardChipsId: 'edit-standard-chips',
    storeInputId: 'edit-store_name',
    storeSelectId: 'edit-store_name-select',
    storeChipsId: 'edit-store-chips',
    priceInputId: 'edit-price',
    amountInputId: 'edit-amount',
    unitInputId: 'edit-unit',
    unitSelectId: 'edit-unit-select',
    previewId: 'edit-unit-price-preview'
  }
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

  // Sync already-fetched master data to scanner immediately after initialization
  setScannerMasterData(masterData);
  setScannerStandardNameOptions(standardNameOptions);
});

/**
 * Fetch and sync categories / stores / products masters + existing standard_name options
 */
async function refreshStandardNameOptions() {
  const [options, fetchedMasters] = await Promise.all([
    fetchStandardNameOptions(),
    fetchMasterData()
  ]);

  masterData = {
    categories: fetchedMasters.categories || [],
    stores: fetchedMasters.stores || [],
    products: fetchedMasters.products || []
  };

  const productNames = dedupeStandardNames(masterData.products.map((p) => p.name));
  const masterNames = productNames.length
    ? productNames
    : options.masterNames?.length
      ? options.masterNames
      : [...REPRESENTATIVE_STANDARD_NAMES];
  const recordNames = options.recordNames || [];

  standardNameOptions = {
    masterNames,
    recordNames,
    allNames: dedupeStandardNames([...masterNames, ...recordNames])
  };

  setScannerMasterData(masterData);
  setScannerStandardNameOptions(standardNameOptions);
  populateStandardNameUI();
  populateStoreNameUI();
}

function getStandardNamesForForm(formKey) {
  const selectedCatId = formAssistState[formKey]?.selectedCategoryId || '';
  if (selectedCatId && masterData.products.length > 0) {
    const filteredProducts = filterProductsByCategory(masterData.products, selectedCatId);
    return dedupeStandardNames(filteredProducts.map((p) => p.name));
  }
  return standardNameOptions.allNames;
}

function populateStandardNameSelectForForm(formKey) {
  const cfg = FORM_FIELD_CONFIGS[formKey];
  if (!cfg) return;
  const select = document.getElementById(cfg.standardSelectId);
  const input = document.getElementById(cfg.standardInputId);
  if (!select) return;

  const currentKey = normalizeStandardNameKey(input?.value || '');
  const names = getStandardNamesForForm(formKey);
  const optionsHtml = names
    .map((name) => {
      const selected = currentKey && normalizeStandardNameKey(name) === currentKey ? ' selected' : '';
      return `<option value="${escapeHtml(name)}"${selected}>${escapeHtml(name)}</option>`;
    })
    .join('');
  select.innerHTML = `<option value="">候補から選択</option>${optionsHtml}`;
}

function renderCategoryFilterForForm(formKey) {
  const cfg = FORM_FIELD_CONFIGS[formKey];
  if (!cfg) return;
  const container = document.getElementById(cfg.categoryContainerId);
  if (!container) return;

  if (!masterData.categories || masterData.categories.length === 0) {
    container.style.display = 'none';
    container.innerHTML = '';
    return;
  }

  const activeCatId = String(formAssistState[formKey]?.selectedCategoryId ?? '');
  const allBtn = `<button type="button" class="category-chip ${activeCatId === '' ? 'active' : ''}" data-category-id="">すべて</button>`;
  const catButtons = masterData.categories
    .map((cat) => {
      const catIdStr = String(cat.id);
      const isActive = activeCatId === catIdStr;
      return `<button type="button" class="category-chip ${isActive ? 'active' : ''}" data-category-id="${escapeHtml(catIdStr)}">${escapeHtml(cat.name)}</button>`;
    })
    .join('');

  container.innerHTML = `
    <span class="candidate-group-label">カテゴリ絞り込み:</span>
    <div class="category-filter-bar">${allBtn}${catButtons}</div>
  `;
  container.style.display = 'flex';
}

function populateStandardNameUI() {
  // 1. Shared <datalist>
  const datalist = document.getElementById('standard-name-options');
  if (datalist) {
    datalist.innerHTML = standardNameOptions.allNames
      .map((name) => `<option value="${escapeHtml(name)}"></option>`)
      .join('');
  }

  // 2. Category filters, select dropdowns, and candidate chips for manual & edit forms
  ['manual', 'edit'].forEach((formKey) => {
    renderCategoryFilterForForm(formKey);
    populateStandardNameSelectForForm(formKey);
    renderFormStandardChips(formKey);
  });
}

function populateStoreNameUI() {
  // 1. Shared store <datalist>
  const datalist = document.getElementById('store-name-options');
  if (datalist) {
    datalist.innerHTML = masterData.stores
      .map((store) => `<option value="${escapeHtml(store.full_name)}"></option>`)
      .join('');
  }

  // 2. Select dropdowns & one-tap chips (manual register & edit modal)
  ['manual', 'edit'].forEach((formKey) => {
    const cfg = FORM_FIELD_CONFIGS[formKey];
    const select = document.getElementById(cfg.storeSelectId);
    const input = document.getElementById(cfg.storeInputId);
    if (select) {
      const currentKey = normalizeStoreMatchKey(input?.value || '');
      const optionsHtml = masterData.stores
        .map((store) => {
          const selected =
            currentKey && normalizeStoreMatchKey(store.full_name) === currentKey ? ' selected' : '';
          return `<option value="${escapeHtml(store.full_name)}"${selected}>${escapeHtml(store.full_name)}</option>`;
        })
        .join('');
      select.innerHTML = `<option value="">店舗を選択</option>${optionsHtml}`;
    }
    renderFormStoreChips(formKey);
  });
}

function syncStoreSelectToInput(selectEl, value) {
  if (!selectEl) return;
  const key = normalizeStoreMatchKey(value);
  let matched = '';
  for (const opt of selectEl.options) {
    if (opt.value && normalizeStoreMatchKey(opt.value) === key) {
      matched = opt.value;
      break;
    }
  }
  selectEl.value = matched;
}

function renderFormStoreChips(formKey) {
  const cfg = FORM_FIELD_CONFIGS[formKey];
  if (!cfg) return;
  const chipsContainer = document.getElementById(cfg.storeChipsId);
  const storeInput = document.getElementById(cfg.storeInputId);
  if (!chipsContainer) return;

  if (!masterData.stores || masterData.stores.length === 0) {
    chipsContainer.style.display = 'none';
    chipsContainer.innerHTML = '';
    return;
  }

  const currentVal = (storeInput?.value || '').trim();
  const currentKey = normalizeStoreMatchKey(currentVal);
  const filtered = filterStoresByQuery(masterData.stores, currentVal, 8);
  const listToRender = filtered.length > 0 ? filtered : masterData.stores.slice(0, 8);

  const buttonsHtml = listToRender
    .map((store) => {
      const isActive = currentKey && normalizeStoreMatchKey(store.full_name) === currentKey;
      return `<button type="button" class="candidate-chip store-candidate ${isActive ? 'active' : ''}" data-store="${escapeHtml(store.full_name)}">${escapeHtml(store.full_name)}</button>`;
    })
    .join('');

  chipsContainer.innerHTML = `
    <span class="candidate-group-label">よく使う店舗（タップで選択）:</span>
    <div class="candidate-chips-list">${buttonsHtml}</div>
  `;
  chipsContainer.style.display = 'flex';
}

function bindStoreNameHelper(formKey) {
  const cfg = FORM_FIELD_CONFIGS[formKey];
  if (!cfg) return;
  const storeInput = document.getElementById(cfg.storeInputId);
  const selectEl = document.getElementById(cfg.storeSelectId);
  const chipsEl = document.getElementById(cfg.storeChipsId);

  if (selectEl && storeInput) {
    selectEl.addEventListener('change', () => {
      if (selectEl.value) {
        storeInput.value = selectEl.value;
        renderFormStoreChips(formKey);
      }
    });
  }

  if (storeInput) {
    storeInput.addEventListener('input', () => {
      syncStoreSelectToInput(selectEl, storeInput.value);
      renderFormStoreChips(formKey);
    });
  }

  if (chipsEl && storeInput) {
    chipsEl.addEventListener('click', (e) => {
      const chip = e.target.closest('.store-candidate');
      if (!chip) return;
      const val = chip.dataset.store || '';
      if (!val) return;
      storeInput.value = val;
      syncStoreSelectToInput(selectEl, val);
      renderFormStoreChips(formKey);
    });
  }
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

function applyProductMasterDefaultsToForm(formKey, standardName) {
  const cfg = FORM_FIELD_CONFIGS[formKey];
  const state = formAssistState[formKey];
  if (!cfg || !state) return;

  const matchedProduct = findProductInMaster(standardName, masterData.products);
  if (!matchedProduct || matchedProduct.amount === null || !matchedProduct.unit) return;

  const amountInput = document.getElementById(cfg.amountInputId);
  const unitInput = document.getElementById(cfg.unitInputId);
  const unitSelect = document.getElementById(cfg.unitSelectId);
  let changed = false;

  if (amountInput && (!amountInput.value.trim() || state.amountAutoFilled)) {
    amountInput.value = String(matchedProduct.amount);
    state.amountAutoFilled = true;
    changed = true;
  }

  if (unitInput && (!unitInput.value.trim() || state.unitAutoFilled)) {
    unitInput.value = matchedProduct.unit;
    state.unitAutoFilled = true;
    syncUnitSelectToInput(unitSelect, matchedProduct.unit);
    changed = true;
  }

  if (changed) {
    updateFormUnitPricePreview({
      priceInputId: cfg.priceInputId,
      amountInputId: cfg.amountInputId,
      unitInputId: cfg.unitInputId,
      previewId: cfg.previewId
    });
  }
}

function renderFormStandardChips(formKey) {
  const cfg = FORM_FIELD_CONFIGS[formKey];
  if (!cfg) return;
  const chipsContainer = document.getElementById(cfg.standardChipsId);
  const productInput = document.getElementById(cfg.productInputId);
  const standardInput = document.getElementById(cfg.standardInputId);
  if (!chipsContainer || !standardInput) return;

  const selectedCatId = formAssistState[formKey]?.selectedCategoryId || '';
  const productVal = (productInput?.value || '').trim();
  const standardVal = (standardInput.value || '').trim();

  let suggestions = [];
  let labelText = 'よく使う候補:';

  if (selectedCatId && masterData.products.length > 0) {
    const filteredProducts = filterProductsByCategory(masterData.products, selectedCatId);
    const catName =
      masterData.categories.find((c) => String(c.id) === String(selectedCatId))?.name || 'カテゴリ';
    labelText = `${catName}の品名候補:`;
    const candidateNames = dedupeStandardNames(filteredProducts.map((p) => p.name));
    suggestions =
      productVal || standardVal
        ? suggestMasterCandidates(productVal, standardVal, candidateNames, 12)
        : candidateNames.slice(0, 12);
  } else {
    suggestions = suggestMasterCandidates(
      productVal,
      standardVal,
      standardNameOptions.masterNames,
      8
    );
  }

  if (suggestions.length === 0) {
    chipsContainer.style.display = 'none';
    chipsContainer.innerHTML = '';
    return;
  }

  const currentKey = normalizeStandardNameKey(standardVal);
  const buttonsHtml = suggestions
    .map((cand) => {
      const isActive = currentKey && normalizeStandardNameKey(cand) === currentKey;
      const prod = findProductInMaster(cand, masterData.products);
      const volHint = prod && prod.amount !== null && prod.unit ? formatAmountAndUnit(prod.amount, prod.unit) : '';
      const hintHtml = volHint ? `<span class="chip-unit-hint">${escapeHtml(volHint)}</span>` : '';
      return `<button type="button" class="candidate-chip master-candidate ${isActive ? 'active' : ''}" data-value="${escapeHtml(cand)}">${escapeHtml(cand)}${hintHtml}</button>`;
    })
    .join('');

  chipsContainer.innerHTML = `
    <span class="candidate-group-label">${escapeHtml(labelText)}</span>
    <div class="candidate-chips-list">${buttonsHtml}</div>
  `;
  chipsContainer.style.display = 'flex';
}

function bindStandardNameHelper(formKey) {
  const cfg = FORM_FIELD_CONFIGS[formKey];
  if (!cfg) return;
  const categoryEl = document.getElementById(cfg.categoryContainerId);
  const productInput = document.getElementById(cfg.productInputId);
  const standardInput = document.getElementById(cfg.standardInputId);
  const selectEl = document.getElementById(cfg.standardSelectId);
  const chipsEl = document.getElementById(cfg.standardChipsId);

  if (categoryEl) {
    categoryEl.addEventListener('click', (e) => {
      const btn = e.target.closest('.category-chip');
      if (!btn) return;
      formAssistState[formKey].selectedCategoryId = btn.dataset.categoryId || '';
      renderCategoryFilterForForm(formKey);
      populateStandardNameSelectForForm(formKey);
      renderFormStandardChips(formKey);
    });
  }

  if (selectEl && standardInput) {
    selectEl.addEventListener('change', () => {
      if (selectEl.value) {
        standardInput.value = selectEl.value;
        applyProductMasterDefaultsToForm(formKey, selectEl.value);
        renderFormStandardChips(formKey);
      }
    });
  }

  if (standardInput) {
    standardInput.addEventListener('input', () => {
      syncSelectToInput(selectEl, standardInput.value);
      applyProductMasterDefaultsToForm(formKey, standardInput.value);
      renderFormStandardChips(formKey);
    });
  }

  if (productInput) {
    productInput.addEventListener('input', () => {
      renderFormStandardChips(formKey);
    });
  }

  if (chipsEl && standardInput) {
    chipsEl.addEventListener('click', (e) => {
      const chip = e.target.closest('.candidate-chip');
      if (!chip) return;
      const val = chip.dataset.value || '';
      standardInput.value = val;
      syncSelectToInput(selectEl, val);
      applyProductMasterDefaultsToForm(formKey, val);
      renderFormStandardChips(formKey);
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

function bindAmountUnitHelper(formKey) {
  const cfg = FORM_FIELD_CONFIGS[formKey];
  const state = formAssistState[formKey];
  if (!cfg || !state) return;

  const priceInput = document.getElementById(cfg.priceInputId);
  const amountInput = document.getElementById(cfg.amountInputId);
  const unitInput = document.getElementById(cfg.unitInputId);
  const unitSelect = document.getElementById(cfg.unitSelectId);

  const refresh = () =>
    updateFormUnitPricePreview({
      priceInputId: cfg.priceInputId,
      amountInputId: cfg.amountInputId,
      unitInputId: cfg.unitInputId,
      previewId: cfg.previewId
    });

  if (unitSelect && unitInput) {
    unitSelect.addEventListener('change', () => {
      unitInput.value = unitSelect.value;
      state.unitAutoFilled = false;
      refresh();
    });
  }

  if (unitInput) {
    unitInput.addEventListener('input', () => {
      state.unitAutoFilled = false;
      syncUnitSelectToInput(unitSelect, unitInput.value);
      refresh();
    });
  }

  if (amountInput) {
    amountInput.addEventListener('input', () => {
      state.amountAutoFilled = false;
      refresh();
    });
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

  bindStandardNameHelper('manual');
  bindStoreNameHelper('manual');
  bindAmountUnitHelper('manual');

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
      formAssistState.manual.selectedCategoryId = '';
      formAssistState.manual.amountAutoFilled = false;
      formAssistState.manual.unitAutoFilled = false;
      document.getElementById('confirmed_at').value = new Date().toISOString().split('T')[0];
      syncUnitSelectToInput(document.getElementById('unit-select'), '');
      syncStoreSelectToInput(document.getElementById('store_name-select'), '');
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

  bindStandardNameHelper('edit');
  bindStoreNameHelper('edit');
  bindAmountUnitHelper('edit');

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

  formAssistState.edit.selectedCategoryId = '';
  formAssistState.edit.amountAutoFilled = false;
  formAssistState.edit.unitAutoFilled = false;

  document.getElementById('edit-id').value = record.id;
  document.getElementById('edit-product_name').value = record.product_name;
  const standardVal = (record.standard_name || '').trim() || record.product_name || '';
  document.getElementById('edit-standard_name').value = standardVal;
  renderCategoryFilterForForm('edit');
  populateStandardNameSelectForForm('edit');
  syncSelectToInput(document.getElementById('edit-standard_name-select'), standardVal);
  renderFormStandardChips('edit');

  document.getElementById('edit-store_name').value = record.store_name;
  syncStoreSelectToInput(document.getElementById('edit-store_name-select'), record.store_name);
  renderFormStoreChips('edit');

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
