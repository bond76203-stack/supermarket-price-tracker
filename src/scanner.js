/**
 * AI flyer / receipt scanner: image select -> analyze -> edit -> bulk register
 */
import { resizeAndConvertToBase64 } from './utils/imageProcessor.js';
import { createPriceRecordsBulk } from './records.js';
import { getCurrentUser } from './auth.js';

const ANALYZE_ENDPOINT = '/.netlify/functions/analyze-flyer';

let deps = { showToast: () => {}, renderIcons: () => {}, onRegistered: () => {}, requireLogin: () => {} };
let state = null; // { document_type, purchase_date, previewUrl }

const $ = (id) => document.getElementById(id);

function escapeAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function initScanner(options = {}) {
  deps = { ...deps, ...options };

  const fileInput = $('scan-file-input');
  if (!fileInput) return;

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
    addItemRow({ product_name: '', price: '' });
    const rows = $('scan-items-list').querySelectorAll('.scan-item-name');
    rows[rows.length - 1]?.focus();
  });

  $('scan-items-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.scan-item-delete');
    if (!btn) return;
    btn.closest('.scan-item-row').remove();
    updateItemCount();
  });

  $('scan-items-list').addEventListener('input', (e) => {
    e.target.classList.remove('input-error');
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
    const { imageBase64, mimeType, previewUrl } = await resizeAndConvertToBase64(file);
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

  $('scan-store-name').value = data.store_name || '';

  // Defaults: receipts are tax-included actual prices; flyers are usually sale prices
  setChip('scan-toggle-tax', isReceipt);
  setChip('scan-toggle-sale', !isReceipt);

  $('scan-items-list').innerHTML = '';
  (data.items || []).forEach(addItemRow);
  if (!data.items || data.items.length === 0) {
    deps.showToast('商品を読み取れませんでした。手動で追加してください');
    addItemRow({ product_name: '', price: '' });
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

function addItemRow(item) {
  const productName = item.product_name || item.item_name || '';
  const row = document.createElement('div');
  row.className = 'scan-item-row';
  row.innerHTML = `
    <input type="text" class="form-input scan-item-name" placeholder="商品名" maxlength="100"
      value="${escapeAttr(productName)}" aria-label="商品名" />
    <div class="scan-item-price-wrap">
      <input type="number" class="form-input scan-item-price" placeholder="価格" min="1" step="1"
        inputmode="numeric" value="${escapeAttr(item.price)}" aria-label="価格（円）" />
      <span class="scan-yen">円</span>
    </div>
    <button type="button" class="scan-item-delete" aria-label="この行を削除">
      <i data-lucide="trash-2"></i>
    </button>
  `;
  $('scan-items-list').appendChild(row);
  deps.renderIcons();
  updateItemCount();
}

function updateItemCount() {
  const n = $('scan-items-list').querySelectorAll('.scan-item-row').length;
  $('scan-item-count').textContent = `${n}件`;
  $('scan-register-btn').disabled = n === 0;
}

function resetScanner() {
  state = null;
  $('scan-result').style.display = 'none';
  $('scan-items-list').innerHTML = '';
  $('scan-store-name').value = '';
  $('scan-store-error').textContent = '';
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

  const records = activeRows.map((r) => ({
    product_name: r.querySelector('.scan-item-name').value,
    price: r.querySelector('.scan-item-price').value,
    store_name: storeName,
    is_tax_included: isTaxIncluded,
    is_sale: isSale,
    memo,
    confirmed_at: state.purchase_date || new Date().toISOString().split('T')[0]
  }));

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
          if (errors.price) row.querySelector('.scan-item-price').classList.add('input-error');
        });
        deps.showToast('赤枠の商品名・価格を確認してください');
      } else {
        deps.showToast('登録に失敗しました: ' + result.error);
      }
      return;
    }

    deps.showToast(`${records.length}件の価格をまとめて登録しました！`);
    resetScanner();
    await deps.onRegistered();
  } finally {
    btn.disabled = false;
    btn.innerHTML = originalHtml;
    deps.renderIcons();
  }
}
