import { getSupabaseClient, getSupabaseCredentials } from './supabase.js';
import { getCurrentUser } from './auth.js';
import { parseAmountValue, normalizeUnitForStorage } from './utils/unitPrice.js';

const LOCAL_STORAGE_RECORDS_KEY = 'supermarket_app_mock_records';

export const REPRESENTATIVE_STANDARD_NAMES = [
  '卵',
  '牛乳',
  '島豆腐',
  '食パン',
  '天然水',
  'お茶',
  'コーラ',
  '洗濯洗剤',
  '食器洗剤詰替用',
  'パックごはん',
  'カップ麺',
  'ポテトチップス',
  '歯磨き粉',
  'ティッシュ',
  'バタークッキー',
  '沖縄黒糖',
  'トイレットペーパー',
  'ハンドソープ',
  'とろけるチーズ',
  '冷凍チャーハン',
  'じゅーしー',
  '沖縄そば',
  'ポークたまご'
];

/**
 * Normalize standard_name for grouping, deduplication, and comparison
 * (trims whitespace, converts full-width/half-width via NFKC, collapses spaces, lowercases)
 */
export function normalizeStandardNameKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Deduplicate standard names while preserving original display order
 */
export function dedupeStandardNames(names = []) {
  const seen = new Set();
  const result = [];
  for (const raw of names) {
    const trimmed = String(raw ?? '').trim();
    if (!trimmed) continue;
    const key = normalizeStandardNameKey(trimmed);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }
  return result;
}

/**
 * Suggest relevant master standard names for a given product_name / standard_name
 */
export function suggestMasterCandidates(productName = '', standardName = '', masterNames = [], limit = 6) {
  const uniqueMaster = dedupeStandardNames(masterNames);
  const normProd = normalizeStandardNameKey(productName);
  const normStd = normalizeStandardNameKey(standardName);

  if (!normProd && !normStd) {
    return uniqueMaster.slice(0, limit);
  }

  const getBigrams = (str) => {
    const clean = str.replace(/\s+/g, '');
    const set = new Set();
    for (let i = 0; i < clean.length - 1; i++) {
      set.add(clean.slice(i, i + 2));
    }
    return set;
  };

  const queryBigrams = getBigrams(normProd + normStd);

  const scored = uniqueMaster.map((name, idx) => {
    const normCand = normalizeStandardNameKey(name);
    let score = 0;
    if (normStd && normCand === normStd) score += 100;
    if (normProd && normProd.includes(normCand)) score += 80;
    if (normStd && normStd.includes(normCand)) score += 70;
    if (normStd && normStd.length >= 1 && normCand.includes(normStd)) score += 50;
    if (normProd && normProd.length >= 2 && normCand.includes(normProd)) score += 45;

    if (queryBigrams.size > 0) {
      const candBigrams = getBigrams(normCand);
      let overlap = 0;
      candBigrams.forEach((bg) => {
        if (queryBigrams.has(bg)) overlap += 1;
      });
      score += overlap * 15;
    }

    return { name, score, idx };
  });

  scored.sort((a, b) => (b.score - a.score) || (a.idx - b.idx));
  return scored.slice(0, limit).map((item) => item.name);
}

// Initial sample data for Demo mode
const INITIAL_DEMO_RECORDS = [
  {
    id: 'demo-rec-1',
    user_id: 'demo-user-12345',
    product_name: '元気牛乳 1000ml',
    standard_name: '牛乳',
    store_name: 'スーパー イオン',
    price: 198,
    amount: 1000,
    unit: 'ml',
    is_tax_included: false,
    is_sale: true,
    memo: '特売日（火曜市）。お一人様2本まで',
    confirmed_at: new Date().toISOString().split('T')[0],
    created_at: new Date(Date.now() - 86400000 * 2).toISOString()
  },
  {
    id: 'demo-rec-2',
    user_id: 'demo-user-12345',
    product_name: 'おいしい牛乳 1L',
    standard_name: '牛乳',
    store_name: 'ライフ 〇〇店',
    price: 218,
    amount: 1,
    unit: 'L',
    is_tax_included: true,
    is_sale: false,
    memo: '通常価格。ポイント2倍デー',
    confirmed_at: new Date().toISOString().split('T')[0],
    created_at: new Date(Date.now() - 86400000 * 1).toISOString()
  },
  {
    id: 'demo-rec-3',
    user_id: 'demo-user-12345',
    product_name: '食パン 6枚切',
    standard_name: '食パン',
    store_name: '業務スーパー',
    price: 118,
    amount: 1,
    unit: 'パック',
    is_tax_included: false,
    is_sale: false,
    memo: '安定して安い！',
    confirmed_at: new Date().toISOString().split('T')[0],
    created_at: new Date().toISOString()
  },
  {
    id: 'demo-rec-4',
    user_id: 'demo-user-12345',
    product_name: 'たまご 10個入',
    standard_name: '卵',
    store_name: 'スーパー イオン',
    price: 238,
    amount: 10,
    unit: '個',
    is_tax_included: true,
    is_sale: true,
    memo: '夕方タイムセール限定',
    confirmed_at: new Date().toISOString().split('T')[0],
    created_at: new Date().toISOString()
  },
  {
    id: 'demo-rec-5',
    user_id: 'demo-user-12345',
    product_name: '国産豚こま切れ肉 250g',
    standard_name: '豚こま切れ肉',
    store_name: 'スーパー イオン',
    price: 348,
    amount: 250,
    unit: 'g',
    is_tax_included: true,
    is_sale: false,
    memo: '精肉コーナー',
    confirmed_at: new Date().toISOString().split('T')[0],
    created_at: new Date().toISOString()
  },
  {
    id: 'demo-rec-6',
    user_id: 'demo-user-12345',
    product_name: '業務用 豚こま切れ肉 1kg',
    standard_name: '豚こま切れ肉',
    store_name: '業務スーパー',
    price: 1180,
    amount: 1,
    unit: 'kg',
    is_tax_included: true,
    is_sale: true,
    memo: 'ジャンボパック',
    confirmed_at: new Date().toISOString().split('T')[0],
    created_at: new Date().toISOString()
  }
];

/**
 * Validate input fields according to requirements
 */
export function validateRecordInput({ product_name, standard_name, store_name, price, amount, unit, memo, confirmed_at }) {
  const errors = {};

  // product_name (text, 1〜100文字)
  const trimmedProduct = (product_name || '').trim();
  if (!trimmedProduct) {
    errors.product_name = '商品名を入力してください';
  } else if (trimmedProduct.length > 100) {
    errors.product_name = '商品名は100文字以内で入力してください';
  }

  // standard_name (text, 任意・最大100文字。空欄時は product_name を補完)
  const trimmedStandard = (standard_name || '').trim();
  if (trimmedStandard.length > 100) {
    errors.standard_name = '基本品名は100文字以内で入力してください';
  }

  // store_name (text, 1〜100文字)
  const trimmedStore = (store_name || '').trim();
  if (!trimmedStore) {
    errors.store_name = '店舗名を入力してください';
  } else if (trimmedStore.length > 100) {
    errors.store_name = '店舗名は100文字以内で入力してください';
  }

  // price (integer, 1以上の正の整数)
  const numPrice = Number(price);
  if (price === '' || price === null || price === undefined || isNaN(numPrice)) {
    errors.price = '価格を数値で入力してください';
  } else if (!Number.isInteger(numPrice) || numPrice < 1) {
    errors.price = '価格は1以上の正の整数（整数値）で入力してください';
  }

  // amount (numeric, 任意・入力時は0より大きい数値)
  const parsedAmount = parseAmountValue(amount);
  if (Number.isNaN(parsedAmount)) {
    errors.amount = '内容量は0より大きい数値で入力してください';
  }

  // unit (text, 任意・最大20文字)
  const trimmedUnit = unit !== null && unit !== undefined ? String(unit).trim() : '';
  if (trimmedUnit.length > 20) {
    errors.unit = '単位は20文字以内で入力してください';
  }

  // memo (text, 最大500文字)
  if (memo && memo.length > 500) {
    errors.memo = 'メモは500文字以内で入力してください';
  }

  // confirmed_at (date)
  if (!confirmed_at) {
    errors.confirmed_at = '確認日を選択してください';
  }

  return {
    isValid: Object.keys(errors).length === 0,
    errors
  };
}

/**
 * Calculate tax-included estimated price (assuming 8% standard tax for groceries)
 */
export function getTaxIncludedPrice(record) {
  if (record.is_tax_included) {
    return Math.round(record.price);
  }
  return Math.round(record.price * 1.08);
}

/**
 * Get LocalStorage mock records for Demo mode
 */
function getLocalMockRecords() {
  const stored = localStorage.getItem(LOCAL_STORAGE_RECORDS_KEY);
  if (!stored) {
    localStorage.setItem(LOCAL_STORAGE_RECORDS_KEY, JSON.stringify(INITIAL_DEMO_RECORDS));
    return INITIAL_DEMO_RECORDS;
  }
  try {
    return JSON.parse(stored);
  } catch {
    return INITIAL_DEMO_RECORDS;
  }
}

function saveLocalMockRecords(records) {
  localStorage.setItem(LOCAL_STORAGE_RECORDS_KEY, JSON.stringify(records));
}

/**
 * Fetch standard name candidates from Supabase `products` table and `price_records.standard_name`
 */
export async function fetchStandardNameOptions() {
  const { isDemo } = getSupabaseCredentials();
  const client = getSupabaseClient();

  if (isDemo || !client) {
    const records = getLocalMockRecords();
    const masterNames = dedupeStandardNames(REPRESENTATIVE_STANDARD_NAMES);
    const recordNames = dedupeStandardNames(
      records.map((r) => r.standard_name).filter(Boolean)
    );
    return {
      masterNames,
      recordNames,
      allNames: dedupeStandardNames([...masterNames, ...recordNames]),
      error: null
    };
  }

  let masterNames = [];
  let recordNames = [];
  let lastError = null;

  try {
    const [productsRes, recordsRes] = await Promise.all([
      client.from('products').select('name').order('name', { ascending: true }),
      client
        .from('price_records')
        .select('standard_name')
        .not('standard_name', 'is', null)
    ]);

    if (productsRes.error) {
      console.warn('Error fetching products master:', productsRes.error);
      lastError = productsRes.error.message || String(productsRes.error);
    } else if (Array.isArray(productsRes.data)) {
      masterNames = dedupeStandardNames(productsRes.data.map((row) => row.name));
    }

    if (recordsRes.error) {
      console.warn('Error fetching standard_name list from price_records:', recordsRes.error);
      if (!lastError) lastError = recordsRes.error.message || String(recordsRes.error);
    } else if (Array.isArray(recordsRes.data)) {
      recordNames = dedupeStandardNames(recordsRes.data.map((row) => row.standard_name));
    }
  } catch (err) {
    console.error('Error fetching standard name options:', err);
    lastError = err.message;
  }

  if (masterNames.length === 0) {
    masterNames = dedupeStandardNames(REPRESENTATIVE_STANDARD_NAMES);
  }

  return {
    masterNames,
    recordNames,
    allNames: dedupeStandardNames([...masterNames, ...recordNames]),
    error: lastError
  };
}

/**
 * Fetch all price records (optionally filtered by search term on both product_name and standard_name)
 */
export async function fetchPriceRecords(searchQuery = '') {
  const { isDemo } = getSupabaseCredentials();
  const client = getSupabaseClient();

  if (isDemo || !client) {
    let records = getLocalMockRecords();
    if (searchQuery.trim()) {
      const q = normalizeStandardNameKey(searchQuery);
      records = records.filter((r) => {
        const pName = normalizeStandardNameKey(r.product_name);
        const sName = normalizeStandardNameKey(r.standard_name);
        return pName.includes(q) || sName.includes(q);
      });
    }
    // Sort by confirmed_at desc, then created_at desc
    records.sort((a, b) => new Date(b.confirmed_at || b.created_at) - new Date(a.confirmed_at || a.created_at));
    return { data: records, error: null };
  }

  try {
    let query = client.from('price_records').select('*').order('confirmed_at', { ascending: false });

    const trimmed = searchQuery.trim();
    if (trimmed) {
      const terms = [...new Set([trimmed, trimmed.normalize('NFKC')])]
        .map((t) => t.replace(/[(),]/g, ' ').trim())
        .filter(Boolean);
      if (terms.length > 0) {
        const conditions = terms.flatMap((term) => [
          `product_name.ilike.%${term}%`,
          `standard_name.ilike.%${term}%`
        ]);
        query = query.or(conditions.join(','));
      }
    }

    const { data, error } = await query;
    return { data: data || [], error: error ? (error.message || String(error)) : null };
  } catch (err) {
    console.error('Error fetching price records:', err);
    return { data: [], error: err.message };
  }
}

/**
 * Fetch records created by current logged-in user
 */
export async function fetchMyRecords() {
  const user = getCurrentUser();
  if (!user) return { data: [], error: 'ログインしていません' };

  const { isDemo } = getSupabaseCredentials();
  const client = getSupabaseClient();

  if (isDemo || !client) {
    const records = getLocalMockRecords().filter(r => r.user_id === user.id);
    records.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    return { data: records, error: null };
  }

  try {
    const { data, error } = await client
      .from('price_records')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false });

    return { data: data || [], error: error ? (error.message || String(error)) : null };
  } catch (err) {
    console.error('Error fetching my records:', err);
    return { data: [], error: err.message };
  }
}

/**
 * Create a new price record
 */
export async function createPriceRecord(recordData) {
  const user = getCurrentUser();
  if (!user) return { data: null, error: 'ログインしてください' };

  const validation = validateRecordInput(recordData);
  if (!validation.isValid) {
    return { data: null, error: '入力内容に不備があります', validationErrors: validation.errors };
  }

  const { isDemo } = getSupabaseCredentials();
  const client = getSupabaseClient();

  const productName = recordData.product_name.trim();
  const standardName = (recordData.standard_name || '').trim() || productName;
  const parsedAmount = parseAmountValue(recordData.amount);
  const normalizedUnit = normalizeUnitForStorage(recordData.unit);

  const payload = {
    user_id: user.id,
    product_name: productName,
    standard_name: standardName,
    store_name: recordData.store_name.trim(),
    price: parseInt(recordData.price, 10),
    amount: Number.isNaN(parsedAmount) ? null : parsedAmount,
    unit: normalizedUnit,
    is_tax_included: Boolean(recordData.is_tax_included),
    is_sale: Boolean(recordData.is_sale),
    memo: recordData.memo ? recordData.memo.trim() : '',
    confirmed_at: recordData.confirmed_at || new Date().toISOString().split('T')[0]
  };

  if (isDemo || !client) {
    const newRecord = {
      ...payload,
      id: 'demo-rec-' + Date.now(),
      created_at: new Date().toISOString()
    };
    const records = getLocalMockRecords();
    records.unshift(newRecord);
    saveLocalMockRecords(records);
    return { data: newRecord, error: null };
  }

  try {
    const { data, error } = await client
      .from('price_records')
      .insert([payload])
      .select()
      .single();

    return { data, error: error ? (error.message || String(error)) : null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Bulk create price records (used by AI flyer/receipt scanner)
 * @param {Array<Object>} recordList - each item follows createPriceRecord's recordData shape
 */
export async function createPriceRecordsBulk(recordList) {
  const user = getCurrentUser();
  if (!user) return { data: null, error: 'ログインしてください' };
  if (!Array.isArray(recordList) || recordList.length === 0) {
    return { data: null, error: '登録する商品がありません' };
  }

  const today = new Date().toISOString().split('T')[0];
  const invalidRows = [];
  const payloads = recordList.map((rec, idx) => {
    const withDate = { ...rec, confirmed_at: rec.confirmed_at || today };
    const validation = validateRecordInput(withDate);
    if (!validation.isValid) invalidRows.push({ index: idx, errors: validation.errors });
    const productName = (withDate.product_name || '').trim();
    const standardName = (withDate.standard_name || '').trim() || productName;
    const parsedAmount = parseAmountValue(withDate.amount);
    const normalizedUnit = normalizeUnitForStorage(withDate.unit);
    return {
      user_id: user.id,
      product_name: productName,
      standard_name: standardName,
      store_name: (withDate.store_name || '').trim(),
      price: parseInt(withDate.price, 10),
      amount: Number.isNaN(parsedAmount) ? null : parsedAmount,
      unit: normalizedUnit,
      is_tax_included: Boolean(withDate.is_tax_included),
      is_sale: Boolean(withDate.is_sale),
      memo: withDate.memo ? withDate.memo.trim() : '',
      confirmed_at: withDate.confirmed_at
    };
  });

  if (invalidRows.length > 0) {
    return { data: null, error: '入力内容に不備があります', invalidRows };
  }

  const { isDemo } = getSupabaseCredentials();
  const client = getSupabaseClient();

  if (isDemo || !client) {
    const now = Date.now();
    const newRecords = payloads.map((p, i) => ({
      ...p,
      id: `demo-rec-${now}-${i}`,
      created_at: new Date(now + i).toISOString()
    }));
    const records = getLocalMockRecords();
    records.unshift(...newRecords);
    saveLocalMockRecords(records);
    return { data: newRecords, error: null };
  }

  try {
    const { data, error } = await client.from('price_records').insert(payloads).select();
    return { data, error: error ? (error.message || String(error)) : null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Update an existing price record
 */
export async function updatePriceRecord(id, recordData) {
  const user = getCurrentUser();
  if (!user) return { data: null, error: 'ログインしてください' };

  const validation = validateRecordInput(recordData);
  if (!validation.isValid) {
    return { data: null, error: '入力内容に不備があります', validationErrors: validation.errors };
  }

  const { isDemo } = getSupabaseCredentials();
  const client = getSupabaseClient();

  const productName = recordData.product_name.trim();
  const standardName = (recordData.standard_name || '').trim() || productName;
  const parsedAmount = parseAmountValue(recordData.amount);
  const normalizedUnit = normalizeUnitForStorage(recordData.unit);

  const payload = {
    product_name: productName,
    standard_name: standardName,
    store_name: recordData.store_name.trim(),
    price: parseInt(recordData.price, 10),
    amount: Number.isNaN(parsedAmount) ? null : parsedAmount,
    unit: normalizedUnit,
    is_tax_included: Boolean(recordData.is_tax_included),
    is_sale: Boolean(recordData.is_sale),
    memo: recordData.memo ? recordData.memo.trim() : '',
    confirmed_at: recordData.confirmed_at
  };

  if (isDemo || !client) {
    let records = getLocalMockRecords();
    const idx = records.findIndex(r => r.id === id);
    if (idx === -1) return { data: null, error: '対象レコードが見つかりません' };
    if (records[idx].user_id !== user.id) return { data: null, error: '編集権限がありません' };

    records[idx] = { ...records[idx], ...payload };
    saveLocalMockRecords(records);
    return { data: records[idx], error: null };
  }

  try {
    const { data, error } = await client
      .from('price_records')
      .update(payload)
      .eq('id', id)
      .eq('user_id', user.id)
      .select()
      .single();

    return { data, error: error ? (error.message || String(error)) : null };
  } catch (err) {
    return { data: null, error: err.message };
  }
}

/**
 * Delete a price record
 */
export async function deletePriceRecord(id) {
  const user = getCurrentUser();
  if (!user) return { error: 'ログインしてください' };

  const { isDemo } = getSupabaseCredentials();
  const client = getSupabaseClient();

  if (isDemo || !client) {
    let records = getLocalMockRecords();
    records = records.filter(r => r.id !== id);
    saveLocalMockRecords(records);
    return { error: null };
  }

  try {
    const { error } = await client
      .from('price_records')
      .delete()
      .eq('id', id)
      .eq('user_id', user.id);

    return { error: error ? (error.message || String(error)) : null };
  } catch (err) {
    return { error: err.message };
  }
}
