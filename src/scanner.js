/**
 * AI flyer / receipt scanner: image select -> analyze -> edit -> bulk register
 */
import { resizeAndConvertToBase64 } from './utils/imageProcessor.js';
import {
  createPriceRecordsBulk,
  fetchStandardNameOptions,
  dedupeStandardNames,
  suggestMasterCandidates,
  normalizeStandardNameKey,
  REPRESENTATIVE_STANDARD_NAMES
} from './records.js';
import {
  COMMON_UNITS,
  calculatePricePer100g,
  formatUnitPrice,
  formatAmountAndUnit,
  normalizeWeightUnit
} from './utils/unitPrice.js';
import {
  fetchMasterData,
  resolveStoreNameWithMaster,
  filterStoresByQuery,
  findProductInMaster,
  normalizeStoreMatchKey
} from './masters.js';
import { getCurrentUser } from './auth.js';

const ANALYZE_ENDPOINT = '/.netlify/functions/analyze-flyer';

let deps = { showToast: () => {}, renderIcons: () => {}, onRegistered: () => {}, requireLogin: () => {} };
let state = null; // { document_type, purchase_date, previewUrl }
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

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function escapeAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function setScannerStandardNameOptions(options) {
  if (!options) return;
  standardNameOptions = {
    masterNames: options.masterNames?.length ? options.masterNames : [...REPRESENTATIVE_STANDARD_NAMES],
    recordNames: options.recordNames || [],
    allNames: options.allNames?.length ? options.allNames : [...REPRESENTATIVE_STANDARD_NAMES]
  };
}

export function setScannerMasterData(data) {
  if (!data) return;
  masterData = {
    categories: Array.isArray(data.categories) ? data.categories : [],
    stores: Array.isArray(data.stores) ? data.stores : [],
    products: Array.isArray(data.products) ? data.products : []
  };
  populateScanStoreOptions();
}

async function ensureStandardNameOptions() {
  const [options, fetchedMasters] = await Promise.all([
    fetchStandardNameOptions(),
    fetchMasterData()
  ]);
  setScannerMasterData(fetchedMasters);
  const productNames = dedupeStandardNames(fetchedMasters.products.map((p) => p.name));
  const masterNames = productNames.length
    ? productNames
    : options.masterNames?.length
      ? options.masterNames
      : [...REPRESENTATIVE_STANDARD_NAMES];
  const recordNames = options.recordNames || [];
  setScannerStandardNameOptions({
    masterNames,
    recordNames,
    allNames: dedupeStandardNames([...masterNames, ...recordNames])
  });
  return standardNameOptions;
}

function populateScanStoreOptions() {
  const selectEl = $('scan-store-name-select');
  const inputEl = $('scan-store-name');
  if (selectEl) {
    const currentKey = normalizeStoreMatchKey(inputEl?.value || '');
    const optionsHtml = masterData.stores
      .map((store) => {
        const isSelected =
          currentKey && normalizeStoreMatchKey(store.full_name) === currentKey ? ' selected' : '';
        return `<option value="${escapeAttr(store.full_name)}"${isSelected}>${escapeHtml(store.full_name)}</option>`;
      })
      .join('');
    selectEl.innerHTML = `<option value="">店舗を選択</option>${optionsHtml}`;
  }
  renderScanStoreChips();
}

function syncScanStoreSelect(storeValue) {
  const selectEl = $('scan-store-name-select');
  if (!selectEl) return;
  const key = normalizeStoreMatchKey(storeValue);
  let matched = '';
  for (const opt of selectEl.options) {
    if (opt.value && normalizeStoreMatchKey(opt.value) === key) {
      matched = opt.value;
      break;
    }
  }
  selectEl.value = matched;
}

function renderScanStoreChips() {
  const chipsContainer = $('scan-store-chips');
  const storeInput = $('scan-store-name');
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
      return `<button type="button" class="candidate-chip store-candidate ${isActive ? 'active' : ''}" data-store="${escapeAttr(store.full_name)}">${escapeHtml(store.full_name)}</button>`;
    })
    .join('');

  chipsContainer.innerHTML = `
    <span class="candidate-group-label">よく使う店舗（タップで選択）:</span>
    <div class="candidate-chips-list">${buttonsHtml}</div>
  `;
  chipsContainer.style.display = 'flex';
}

function setScanStoreMatchedNote(message = '') {
  const noteEl = $('scan-store-matched-note');
  if (!noteEl) return;
  if (message) {
    noteEl.textContent = message;
    noteEl.style.display = 'inline-flex';
  } else {
    noteEl.textContent = '';
    noteEl.style.display = 'none';
  }
}

export function initScanner(options = {}) {
  deps = { ...deps, ...options };

  const fileInput = $('scan-file-input');
  if (!fileInput) return;

  ensureStandardNameOptions();

  const scanStoreInput = $('scan-store-name');
  const scanStoreSelect = $('scan-store-name-select');
  const scanStoreChips = $('scan-store-chips');

  if (scanStoreInput) {
    scanStoreInput.addEventListener('input', () => {
      scanStoreInput.classList.remove('input-error');
      $('scan-store-error').textContent = '';
      setScanStoreMatchedNote('');
      syncScanStoreSelect(scanStoreInput.value);
      renderScanStoreChips();
    });
  }

  if (scanStoreSelect && scanStoreInput) {
    scanStoreSelect.addEventListener('change', () => {
      if (scanStoreSelect.value) {
        scanStoreInput.value = scanStoreSelect.value;
        scanStoreInput.classList.remove('input-error');
        $('scan-store-error').textContent = '';
        setScanStoreMatchedNote('');
        renderScanStoreChips();
      }
    });
  }

  if (scanStoreChips && scanStoreInput) {
    scanStoreChips.addEventListener('click', (e) => {
      const chip = e.target.closest('.store-candidate');
      if (!chip) return;
      const storeName = chip.dataset.store || '';
      if (!storeName) return;
      scanStoreInput.value = storeName;
      scanStoreInput.classList.remove('input-error');
      $('scan-store-error').textContent = '';
      setScanStoreMatchedNote('');
      syncScanStoreSelect(storeName);
      renderScanStoreChips();
    });
  }

  fileInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    fileInput.value = ''; // allow re-selecting same file
    if (!file) return;
    if (!getCurrentUser()) {
      deps.showToast('読み取り・登録にはログインが必要です');
      deps.requireLogin();
      return;
    }
    await analyzeFile(file);
  });

  $('scan-add-row-btn').addEventListener('click', () => {
    addItemRow({
      product_name: '',
      standard_name: '',
      needs_review: true,
      standard_name_candidates: [],
      price: '',
      amount: '',
      unit: ''
    });
    const rows = $('scan-items-list').querySelectorAll('.scan-item-name');
    rows[rows.length - 1]?.focus();
  });

  $('scan-items-list').addEventListener('click', (e) => {
    const deleteBtn = e.target.closest('.scan-item-delete');
    if (deleteBtn) {
      deleteBtn.closest('.scan-item-row').remove();
      updateItemCount();
      return;
    }

    const chipBtn = e.target.closest('.candidate-chip');
    if (chipBtn) {
      const row = chipBtn.closest('.scan-item-row');
      const value = chipBtn.dataset.value || '';
      applyStandardNameToRow(row, value, { markResolved: true });
    }
  });

  $('scan-items-list').addEventListener('change', (e) => {
    const row = e.target.closest('.scan-item-row');
    if (!row) return;

    if (e.target.classList.contains('scan-item-standard-select')) {
      const selectedVal = e.target.value;
      if (selectedVal) {
        applyStandardNameToRow(row, selectedVal, { markResolved: true });
      }
    } else if (e.target.classList.contains('scan-item-unit-select')) {
      const unitInput = row.querySelector('.scan-item-unit');
      if (unitInput) {
        unitInput.value = e.target.value;
        unitInput.classList.remove('input-error');
      }
      row.dataset.unitAutoFilled = 'false';
      updateRowUnitPricePreview(row);
    }
  });

  $('scan-items-list').addEventListener('input', (e) => {
    e.target.classList.remove('input-error');
    const row = e.target.closest('.scan-item-row');
    if (!row) return;

    if (e.target.classList.contains('scan-item-standard')) {
      const val = e.target.value.trim();
      setRowReviewState(row, !val);
      syncRowStandardControls(row, e.target.value);
      if (!val) {
        ensureCandidateAreaVisible(row);
      }
      updateItemCount();
    } else if (e.target.classList.contains('scan-item-name')) {
      if (row.dataset.needsReview === 'true' || row.dataset.hasCandidates === 'true') {
        renderRowCandidates(row);
      }
    } else if (e.target.classList.contains('scan-item-unit')) {
      row.dataset.unitAutoFilled = 'false';
      syncRowUnitSelect(row, e.target.value);
      updateRowUnitPricePreview(row);
    } else if (e.target.classList.contains('scan-item-amount')) {
      row.dataset.amountAutoFilled = 'false';
      updateRowUnitPricePreview(row);
    } else if (e.target.classList.contains('scan-item-price')) {
      updateRowUnitPricePreview(row);
    }
  });

  $('scan-cancel-btn').addEventListener('click', resetScanner);
  $('scan-register-btn').addEventListener('click', registerAll);

  ['scan-toggle-tax', 'scan-toggle-sale'].forEach((id) => {
    const chip = $(id);
    const cb = chip.querySelector('input');
    cb.addEventListener('change', () => chip.classList.toggle(chipClass(id), cb.checked));
  });
}

function setLoading(isLoading, message = 'AIが読み取り中...') {
  $('scan-loading').style.display = isLoading ? 'flex' : 'none';
  $('scan-loading-text').textContent = message;
  $('scan-select-label').classList.toggle('disabled', isLoading);
}

async function analyzeFile(file) {
  resetScanner();
  setLoading(true, '画像を最適化中...');

  try {
    const [{ imageBase64, mimeType, previewUrl }] = await Promise.all([
      resizeAndConvertToBase64(file),
      ensureStandardNameOptions()
    ]);
    setLoading(true, 'AIが読み取り中...');

    const res = await fetch(ANALYZE_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64, image: imageBase64, mimeType })
    });

    let data;
    try {
      data = await res.json();
    } catch {
      throw new Error(`解析サーバーに接続できませんでした (HTTP ${res.status})`);
    }
    if (!res.ok) throw new Error(data?.error || `解析に失敗しました (HTTP ${res.status})`);

    renderResult(data, previewUrl);
  } catch (err) {
    console.error('Scan failed:', err);
    deps.showToast(err.message || '読み取りに失敗しました');
  } finally {
    setLoading(false);
  }
}

function renderResult(data, previewUrl) {
  const isReceipt = data.document_type === 'receipt';
  state = { document_type: data.document_type || 'flyer', purchase_date: data.purchase_date || '', previewUrl };

  $('scan-preview-img').src = previewUrl;

  const badge = $('scan-type-badge');
  if (data.document_type) {
    badge.textContent = isReceipt ? 'レシート' : 'チラシ';
    badge.className = `scan-type-badge ${isReceipt ? 'receipt' : 'flyer'}`;
    badge.style.display = 'inline-block';
  } else {
    badge.style.display = 'none';
  }

  const dateEl = $('scan-purchase-date');
  if (state.purchase_date) {
    dateEl.textContent = `購入日: ${state.purchase_date}`;
    dateEl.style.display = 'inline-flex';
  } else {
    dateEl.style.display = 'none';
  }

  const rawAiStore = String(data.store_name || '').trim();
  const { storeName: resolvedStoreName, matchedStore } = resolveStoreNameWithMaster(
    rawAiStore,
    masterData.stores
  );
  $('scan-store-name').value = resolvedStoreName;
  populateScanStoreOptions();
  if (matchedStore && rawAiStore) {
    setScanStoreMatchedNote(
      matchedStore.full_name !== rawAiStore
        ? `AI読み取り「${rawAiStore}」→ マスタ店舗を自動セット`
        : 'マスタ店舗と一致しました'
    );
  } else {
    setScanStoreMatchedNote('');
  }

  // Defaults: receipts are tax-included actual prices; flyers are usually sale prices
  setChip('scan-toggle-tax', isReceipt);
  setChip('scan-toggle-sale', !isReceipt);

  $('scan-items-list').innerHTML = '';
  (data.items || []).forEach(addItemRow);
  if (!data.items || data.items.length === 0) {
    deps.showToast('商品を読み取れませんでした。手動で追加してください');
    addItemRow({
      product_name: '',
      standard_name: '',
      needs_review: true,
      standard_name_candidates: [],
      price: '',
      amount: '',
      unit: ''
    });
  }

  $('scan-result').style.display = 'block';
  deps.renderIcons();
  $('scan-result').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function setChip(id, checked) {
  const chip = $(id);
  chip.querySelector('input').checked = checked;
  chip.classList.toggle(chipClass(id), checked);
}

function chipClass(id) {
  return id === 'scan-toggle-sale' ? 'active-sale' : 'active';
}

function buildSelectOptionsHtml(selectedValue = '') {
  const selectedKey = normalizeStandardNameKey(selectedValue);
  const optionsHtml = standardNameOptions.allNames
    .map((name) => {
      const isSelected = selectedKey && normalizeStandardNameKey(name) === selectedKey ? ' selected' : '';
      return `<option value="${escapeAttr(name)}"${isSelected}>${escapeHtml(name)}</option>`;
    })
    .join('');
  return `<option value="">候補から選択</option>${optionsHtml}`;
}

function getMatchedCommonUnit(unitValue) {
  const trimmed = String(unitValue ?? '').trim();
  if (!trimmed) return '';
  const weightUnit = normalizeWeightUnit(trimmed);
  if (weightUnit) return weightUnit;
  const matched = COMMON_UNITS.find((u) => u === trimmed || u.toLowerCase() === trimmed.toLowerCase());
  return matched || '';
}

function buildUnitSelectOptionsHtml(selectedValue = '') {
  const matched = getMatchedCommonUnit(selectedValue);
  const optionsHtml = COMMON_UNITS.map((unit) => {
    const isSelected = matched === unit ? ' selected' : '';
    return `<option value="${escapeAttr(unit)}"${isSelected}>${escapeHtml(unit)}</option>`;
  }).join('');
  return `<option value="">単位選択</option>${optionsHtml}`;
}

function syncRowUnitSelect(row, unitValue) {
  const select = row.querySelector('.scan-item-unit-select');
  if (!select) return;
  select.value = getMatchedCommonUnit(unitValue);
}

function updateRowUnitPricePreview(row) {
  const previewEl = row.querySelector('.scan-unit-price-preview');
  if (!previewEl) return;
  const price = row.querySelector('.scan-item-price')?.value;
  const amount = row.querySelector('.scan-item-amount')?.value;
  const unit = row.querySelector('.scan-item-unit')?.value;
  const per100g = calculatePricePer100g(price, amount, unit);

  if (per100g !== null) {
    previewEl.textContent = `100gあたり 約${formatUnitPrice(per100g)}円`;
    previewEl.style.display = 'inline-flex';
  } else {
    previewEl.textContent = '';
    previewEl.style.display = 'none';
  }
}

function buildCandidateChipsHtml(productName, standardName, aiCandidates = []) {
  const currentKey = normalizeStandardNameKey(standardName);
  const uniqueAi = dedupeStandardNames(aiCandidates).slice(0, 3);
  const aiKeySet = new Set(uniqueAi.map(normalizeStandardNameKey));

  const masterSuggestions = suggestMasterCandidates(
    productName,
    standardName,
    standardNameOptions.masterNames,
    6
  ).filter((name) => !aiKeySet.has(normalizeStandardNameKey(name)));

  let html = '';

  if (uniqueAi.length > 0) {
    const aiButtons = uniqueAi
      .map((cand) => {
        const isActive = currentKey && normalizeStandardNameKey(cand) === currentKey;
        return `<button type="button" class="candidate-chip ai-candidate ${isActive ? 'active' : ''}" data-value="${escapeAttr(cand)}">${escapeHtml(cand)}</button>`;
      })
      .join('');
    html += `
      <div class="candidate-chip-group">
        <span class="candidate-group-label">AI候補:</span>
        <div class="candidate-chips-list">${aiButtons}</div>
      </div>
    `;
  }

  if (masterSuggestions.length > 0) {
    const masterButtons = masterSuggestions
      .map((cand) => {
        const isActive = currentKey && normalizeStandardNameKey(cand) === currentKey;
        const prod = findProductInMaster(cand, masterData.products);
        const volHint = prod && prod.amount !== null && prod.unit ? formatAmountAndUnit(prod.amount, prod.unit) : '';
        const hintHtml = volHint ? `<span class="chip-unit-hint">${escapeHtml(volHint)}</span>` : '';
        return `<button type="button" class="candidate-chip master-candidate ${isActive ? 'active' : ''}" data-value="${escapeAttr(cand)}">${escapeHtml(cand)}${hintHtml}</button>`;
      })
      .join('');
    html += `
      <div class="candidate-chip-group">
        <span class="candidate-group-label">マスタ候補:</span>
        <div class="candidate-chips-list">${masterButtons}</div>
      </div>
    `;
  }

  html += '<div class="candidate-free-hint">候補にない場合は上の基本品名欄へ直接入力できます</div>';
  return html;
}

function renderRowCandidates(row) {
  const area = row.querySelector('.scan-candidates-area');
  if (!area) return;
  const productName = row.querySelector('.scan-item-name')?.value || '';
  const standardName = row.querySelector('.scan-item-standard')?.value || '';
  let aiCandidates = [];
  try {
    aiCandidates = JSON.parse(row.dataset.aiCandidates || '[]');
  } catch {
    aiCandidates = [];
  }
  area.innerHTML = buildCandidateChipsHtml(productName, standardName, aiCandidates);
}

function ensureCandidateAreaVisible(row) {
  const area = row.querySelector('.scan-candidates-area');
  if (!area) return;
  row.dataset.hasCandidates = 'true';
  area.style.display = 'flex';
  renderRowCandidates(row);
}

function setRowReviewState(row, needsReview) {
  row.dataset.needsReview = needsReview ? 'true' : 'false';
  row.classList.toggle('needs-review', needsReview);
  const banner = row.querySelector('.scan-review-banner');
  if (banner) {
    banner.style.display = needsReview ? 'flex' : 'none';
  }
}

function syncRowStandardControls(row, value) {
  const select = row.querySelector('.scan-item-standard-select');
  const normVal = normalizeStandardNameKey(value);
  if (select) {
    let matched = '';
    for (const opt of select.options) {
      if (opt.value && normalizeStandardNameKey(opt.value) === normVal) {
        matched = opt.value;
        break;
      }
    }
    select.value = matched;
  }

  row.querySelectorAll('.candidate-chip').forEach((chip) => {
    const isMatch = normVal && normalizeStandardNameKey(chip.dataset.value) === normVal;
    chip.classList.toggle('active', Boolean(isMatch));
  });
}

function applyProductMasterDefaultsToRow(row, standardName) {
  const matchedProduct = findProductInMaster(standardName, masterData.products);
  if (!matchedProduct || matchedProduct.amount === null || !matchedProduct.unit) return;

  const amountInput = row.querySelector('.scan-item-amount');
  const unitInput = row.querySelector('.scan-item-unit');
  let changed = false;

  if (amountInput && (!amountInput.value.trim() || row.dataset.amountAutoFilled === 'true')) {
    amountInput.value = String(matchedProduct.amount);
    amountInput.classList.remove('input-error');
    row.dataset.amountAutoFilled = 'true';
    changed = true;
  }

  if (unitInput && (!unitInput.value.trim() || row.dataset.unitAutoFilled === 'true')) {
    unitInput.value = matchedProduct.unit;
    unitInput.classList.remove('input-error');
    row.dataset.unitAutoFilled = 'true';
    syncRowUnitSelect(row, matchedProduct.unit);
    changed = true;
  }

  if (changed) {
    updateRowUnitPricePreview(row);
  }
}

function applyStandardNameToRow(row, value, { markResolved = false } = {}) {
  const input = row.querySelector('.scan-item-standard');
  if (!input) return;
  input.value = value;
  input.classList.remove('input-error');
  if (markResolved && value.trim()) {
    setRowReviewState(row, false);
  }
  syncRowStandardControls(row, value);
  applyProductMasterDefaultsToRow(row, value);
  updateItemCount();
}

function addItemRow(item) {
  const productName = item.product_name || item.item_name || '';
  const standardName = (item.standard_name || '').trim();
  const amountValue =
    item.amount !== null && item.amount !== undefined && String(item.amount).trim() !== ''
      ? String(item.amount)
      : '';
  const unitValue = item.unit !== null && item.unit !== undefined ? String(item.unit).trim() : '';
  const aiCandidates = Array.isArray(item.standard_name_candidates)
    ? dedupeStandardNames(item.standard_name_candidates).slice(0, 3)
    : [];
  const needsReview = Boolean(item.needs_review) || !standardName;
  const showCandidates = needsReview || aiCandidates.length > 0;

  const row = document.createElement('div');
  row.className = `scan-item-row ${needsReview ? 'needs-review' : ''}`;
  row.dataset.needsReview = needsReview ? 'true' : 'false';
  row.dataset.hasCandidates = showCandidates ? 'true' : 'false';
  row.dataset.aiCandidates = JSON.stringify(aiCandidates);

  row.innerHTML = `
    <div class="scan-review-banner" style="display: ${needsReview ? 'flex' : 'none'};">
      <span class="review-badge">要確認</span>
      <span class="review-hint">基本品名を候補から選択するか、新しく入力してください</span>
    </div>
    <div class="scan-item-main">
      <input type="text" class="form-input scan-item-name" placeholder="具体的な商品名（例: 元気牛乳 1000ml）" maxlength="100"
        value="${escapeAttr(productName)}" aria-label="商品名" />
      <div class="scan-item-price-wrap">
        <input type="number" class="form-input scan-item-price" placeholder="価格" min="1" step="1"
          inputmode="numeric" value="${escapeAttr(item.price)}" aria-label="価格（円）" />
        <span class="scan-yen">円</span>
      </div>
      <button type="button" class="scan-item-delete" aria-label="この行を削除">
        <i data-lucide="trash-2"></i>
      </button>
    </div>
    <div class="scan-item-unit-row">
      <span class="scan-standard-label">内容量・単位</span>
      <div class="scan-amount-unit-controls">
        <input type="number" class="form-input scan-item-amount" placeholder="内容量 (例: 200)" min="0.01" step="any"
          inputmode="decimal" value="${escapeAttr(amountValue)}" aria-label="内容量" />
        <input type="text" class="form-input scan-item-unit" list="unit-options" placeholder="単位 (g, kg等)" maxlength="20"
          autocomplete="off" value="${escapeAttr(unitValue)}" aria-label="単位" />
        <select class="form-select scan-item-unit-select" aria-label="よく使う単位から選択">
          ${buildUnitSelectOptionsHtml(unitValue)}
        </select>
      </div>
      <div class="unit-price-preview scan-unit-price-preview" style="display: none;"></div>
    </div>
    <div class="scan-item-standard-row">
      <span class="scan-standard-label">基本品名</span>
      <div class="scan-standard-controls">
        <input type="text" class="form-input scan-item-standard" list="standard-name-options"
          placeholder="例: 牛乳（空欄時は商品名を使用）" maxlength="100" autocomplete="off"
          value="${escapeAttr(standardName)}" aria-label="基本品名" />
        <select class="form-select scan-item-standard-select" aria-label="基本品名の候補から選択">
          ${buildSelectOptionsHtml(standardName)}
        </select>
      </div>
    </div>
    <div class="scan-candidates-area" style="display: ${showCandidates ? 'flex' : 'none'};">
      ${showCandidates ? buildCandidateChipsHtml(productName, standardName, aiCandidates) : ''}
    </div>
  `;

  $('scan-items-list').appendChild(row);
  updateRowUnitPricePreview(row);
  deps.renderIcons();
  updateItemCount();
}

function updateItemCount() {
  const rows = [...$('scan-items-list').querySelectorAll('.scan-item-row')];
  const n = rows.length;
  const reviewCount = rows.filter((r) => r.dataset.needsReview === 'true').length;
  const countEl = $('scan-item-count');
  if (countEl) {
    countEl.innerHTML =
      reviewCount > 0
        ? `${n}件 <span class="review-count-pill">要確認 ${reviewCount}件</span>`
        : `${n}件`;
  }
  $('scan-register-btn').disabled = n === 0;
}

function resetScanner() {
  state = null;
  $('scan-result').style.display = 'none';
  $('scan-items-list').innerHTML = '';
  $('scan-store-name').value = '';
  $('scan-store-error').textContent = '';
  syncScanStoreSelect('');
  setScanStoreMatchedNote('');
  renderScanStoreChips();
}

async function registerAll() {
  if (!state) return;
  if (!getCurrentUser()) {
    deps.showToast('ログインしてください');
    deps.requireLogin();
    return;
  }

  const storeInput = $('scan-store-name');
  const storeName = storeInput.value.trim();
  $('scan-store-error').textContent = '';
  storeInput.classList.remove('input-error');
  if (!storeName) {
    $('scan-store-error').textContent = '店舗名を入力してください';
    storeInput.classList.add('input-error');
    storeInput.focus();
    return;
  }

  const isTaxIncluded = $('scan-toggle-tax').querySelector('input').checked;
  const isSale = $('scan-toggle-sale').querySelector('input').checked;
  const memo = state.document_type === 'receipt' ? 'AI読み取り（レシート）' : 'AI読み取り（チラシ）';

  const rows = [...$('scan-items-list').querySelectorAll('.scan-item-row')];
  // Skip fully empty rows
  const activeRows = rows.filter((r) =>
    r.querySelector('.scan-item-name').value.trim() || r.querySelector('.scan-item-price').value.trim()
  );
  if (activeRows.length === 0) {
    deps.showToast('登録する商品がありません');
    return;
  }

  const records = activeRows.map((r) => {
    const productName = r.querySelector('.scan-item-name').value;
    const standardName = r.querySelector('.scan-item-standard')?.value || '';
    const amountVal = r.querySelector('.scan-item-amount')?.value ?? '';
    const unitVal = r.querySelector('.scan-item-unit')?.value ?? '';
    return {
      product_name: productName,
      standard_name: standardName.trim() || productName.trim(),
      price: r.querySelector('.scan-item-price').value,
      amount: amountVal,
      unit: unitVal,
      store_name: storeName,
      is_tax_included: isTaxIncluded,
      is_sale: isSale,
      memo,
      confirmed_at: state.purchase_date || new Date().toISOString().split('T')[0]
    };
  });

  const btn = $('scan-register-btn');
  btn.disabled = true;
  const originalHtml = btn.innerHTML;
  btn.textContent = '登録中...';

  try {
    const result = await createPriceRecordsBulk(records);
    if (result.error) {
      if (result.invalidRows) {
        result.invalidRows.forEach(({ index, errors }) => {
          const row = activeRows[index];
          if (errors.product_name) row.querySelector('.scan-item-name').classList.add('input-error');
          if (errors.standard_name) row.querySelector('.scan-item-standard')?.classList.add('input-error');
          if (errors.price) row.querySelector('.scan-item-price').classList.add('input-error');
          if (errors.amount) row.querySelector('.scan-item-amount')?.classList.add('input-error');
          if (errors.unit) row.querySelector('.scan-item-unit')?.classList.add('input-error');
        });
        deps.showToast('赤枠の商品名・価格・内容量を確認してください');
      } else {
        deps.showToast('登録に失敗しました: ' + result.error);
      }
      return;
    }

    deps.showToast(`${records.length}件の価格をまとめて登録しました！`);
    resetScanner();
    await ensureStandardNameOptions();
    await deps.onRegistered();
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
    deps.renderIcons();
  }
}
