/**
 * マスタデータ（categories / stores / products）の取得・フォールバック・検索ヘルパー
 */
import { getSupabaseClient, getSupabaseCredentials } from './supabase.js';
import { normalizeStandardNameKey } from './records.js';

export const FALLBACK_CATEGORIES = [
  { id: 'cat-dairy', name: '乳製品・卵' },
  { id: 'cat-meat', name: '精肉・鮮魚' },
  { id: 'cat-bakery', name: 'パン・麺・ごはん' },
  { id: 'cat-drink', name: '飲料' },
  { id: 'cat-snack', name: '菓子・食品' },
  { id: 'cat-daily', name: '日用品' }
];

export const FALLBACK_STORES = [
  { id: 'store-1', name: 'サンエー', branch_name: '浦添西海岸パルコシティ店', full_name: 'サンエー 浦添西海岸パルコシティ店', city: '浦添市' },
  { id: 'store-2', name: 'サンエー', branch_name: '経塚シティ店', full_name: 'サンエー 経塚シティ店', city: '浦添市' },
  { id: 'store-3', name: 'かねひで', branch_name: '浦添店', full_name: 'かねひで 浦添店', city: '浦添市' },
  { id: 'store-4', name: 'マックスバリュ', branch_name: '牧港店', full_name: 'マックスバリュ 牧港店', city: '浦添市' },
  { id: 'store-5', name: 'イオン', branch_name: '那覇店', full_name: 'イオン 那覇店', city: '那覇市' },
  { id: 'store-6', name: '業務スーパー', branch_name: '浦添店', full_name: '業務スーパー 浦添店', city: '浦添市' }
];

export const FALLBACK_PRODUCTS = [
  { id: 'prod-1', name: '牛乳', category_id: 'cat-dairy', amount: 1000, unit: 'ml' },
  { id: 'prod-2', name: '卵', category_id: 'cat-dairy', amount: 10, unit: '個' },
  { id: 'prod-3', name: 'とろけるチーズ', category_id: 'cat-dairy', amount: 200, unit: 'g' },
  { id: 'prod-4', name: '島豆腐', category_id: 'cat-dairy', amount: 1, unit: 'パック' },
  { id: 'prod-5', name: '豚こま切れ肉', category_id: 'cat-meat', amount: 250, unit: 'g' },
  { id: 'prod-6', name: '鶏むね肉', category_id: 'cat-meat', amount: 300, unit: 'g' },
  { id: 'prod-7', name: '食パン', category_id: 'cat-bakery', amount: 1, unit: 'パック' },
  { id: 'prod-8', name: 'パックごはん', category_id: 'cat-bakery', amount: 3, unit: 'パック' },
  { id: 'prod-9', name: 'カップ麺', category_id: 'cat-bakery', amount: 1, unit: '個' },
  { id: 'prod-10', name: '沖縄そば', category_id: 'cat-bakery', amount: 200, unit: 'g' },
  { id: 'prod-11', name: '冷凍チャーハン', category_id: 'cat-bakery', amount: 450, unit: 'g' },
  { id: 'prod-12', name: 'じゅーしー', category_id: 'cat-bakery', amount: 1, unit: 'パック' },
  { id: 'prod-13', name: 'ポークたまご', category_id: 'cat-bakery', amount: 1, unit: '個' },
  { id: 'prod-14', name: '天然水', category_id: 'cat-drink', amount: 2, unit: 'L' },
  { id: 'prod-15', name: 'お茶', category_id: 'cat-drink', amount: 2, unit: 'L' },
  { id: 'prod-16', name: 'コーラ', category_id: 'cat-drink', amount: 1.5, unit: 'L' },
  { id: 'prod-17', name: 'ポテトチップス', category_id: 'cat-snack', amount: 60, unit: 'g' },
  { id: 'prod-18', name: 'バタークッキー', category_id: 'cat-snack', amount: 1, unit: 'パック' },
  { id: 'prod-19', name: '沖縄黒糖', category_id: 'cat-snack', amount: 200, unit: 'g' },
  { id: 'prod-20', name: '洗濯洗剤', category_id: 'cat-daily', amount: 800, unit: 'g' },
  { id: 'prod-21', name: '食器洗剤詰替用', category_id: 'cat-daily', amount: 770, unit: 'ml' },
  { id: 'prod-22', name: '歯磨き粉', category_id: 'cat-daily', amount: 130, unit: 'g' },
  { id: 'prod-23', name: 'ティッシュ', category_id: 'cat-daily', amount: 5, unit: 'パック' },
  { id: 'prod-24', name: 'トイレットペーパー', category_id: 'cat-daily', amount: 12, unit: '本' },
  { id: 'prod-25', name: 'ハンドソープ', category_id: 'cat-daily', amount: 250, unit: 'ml' }
];

function normalizeCategoryRow(row) {
  const name = String(row?.name ?? '').trim();
  if (!name) return null;
  return {
    id: row?.id ?? name,
    name
  };
}

function normalizeStoreRow(row) {
  const name = String(row?.name ?? '').trim();
  const branchName = String(row?.branch_name ?? '').trim();
  const fullName =
    String(row?.full_name ?? '').trim() ||
    [name, branchName].filter(Boolean).join(' ');
  const city = String(row?.city ?? '').trim();

  if (!fullName && !name) return null;
  return {
    id: row?.id ?? fullName,
    name: name || fullName,
    branch_name: branchName,
    full_name: fullName || name,
    city
  };
}

function normalizeProductRow(row) {
  const name = String(row?.name ?? '').trim();
  if (!name) return null;

  let amount = null;
  if (row?.amount !== null && row?.amount !== undefined && String(row.amount).trim() !== '') {
    const parsed = Number(String(row.amount).normalize('NFKC').trim());
    if (Number.isFinite(parsed) && parsed > 0) {
      amount = parsed;
    }
  }

  const unit =
    row?.unit !== null && row?.unit !== undefined
      ? String(row.unit).trim() || null
      : null;

  return {
    id: row?.id ?? name,
    name,
    category_id: row?.category_id ?? null,
    amount,
    unit
  };
}

/**
 * 文字列照合用に正規化（NFKC・小文字化・空白および記号除去）
 */
export function normalizeStoreMatchKey(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s　・\-ー_()（）[\]「」『』.,。、/]+/g, '');
}

/**
 * Supabase から categories / stores / products マスタを取得する。
 * Demo モード時はフォールバックデータを返し、通信失敗時は各テーブルごとに安全に空配列へフォールバックする。
 */
export async function fetchMasterData() {
  const { isDemo } = getSupabaseCredentials();
  const client = getSupabaseClient();

  if (isDemo || !client) {
    return {
      categories: FALLBACK_CATEGORIES.map((c) => ({ ...c })),
      stores: FALLBACK_STORES.map((s) => ({ ...s })),
      products: FALLBACK_PRODUCTS.map((p) => ({ ...p })),
      errors: {}
    };
  }

  const errors = {};
  let categories = [];
  let stores = [];
  let products = [];

  try {
    const [categoriesRes, storesRes, productsRes] = await Promise.all([
      client
        .from('categories')
        .select('id, name')
        .order('id', { ascending: true }),
      client
        .from('stores')
        .select('id, name, branch_name, full_name, city')
        .order('full_name', { ascending: true }),
      client
        .from('products')
        .select('id, name, category_id, amount, unit')
        .order('name', { ascending: true })
    ]);

    if (categoriesRes.error) {
      console.warn('Error fetching categories master:', categoriesRes.error);
      errors.categories = categoriesRes.error.message || String(categoriesRes.error);
    } else if (Array.isArray(categoriesRes.data)) {
      categories = categoriesRes.data.map(normalizeCategoryRow).filter(Boolean);
    }

    if (storesRes.error) {
      console.warn('Error fetching stores master:', storesRes.error);
      errors.stores = storesRes.error.message || String(storesRes.error);
    } else if (Array.isArray(storesRes.data)) {
      stores = storesRes.data.map(normalizeStoreRow).filter(Boolean);
    }

    if (productsRes.error) {
      console.warn('Error fetching products master:', productsRes.error);
      errors.products = productsRes.error.message || String(productsRes.error);
    } else if (Array.isArray(productsRes.data)) {
      products = productsRes.data.map(normalizeProductRow).filter(Boolean);
    }
  } catch (err) {
    console.error('Error fetching master data:', err);
    errors.general = err.message || String(err);
  }

  return {
    categories,
    stores,
    products,
    errors
  };
}

/**
 * 読み取った店舗名から stores マスタの full_name または name に部分一致する店舗を探す。
 * 複数一致した場合は full_name 完全一致 > full_name 部分一致 > name+branch_name > name 一致 の優先度で最適な候補を返す。
 *
 * @param {string} rawStoreName
 * @param {Array<Object>} stores
 * @returns {Object|null}
 */
export function matchStoreFromMaster(rawStoreName, stores = []) {
  const trimmed = String(rawStoreName ?? '').trim();
  const rawKey = normalizeStoreMatchKey(trimmed);
  if (!rawKey || !Array.isArray(stores) || stores.length === 0) {
    return null;
  }

  let bestStore = null;
  let bestScore = 0;

  for (const store of stores) {
    const fullName = String(store?.full_name ?? '').trim();
    const name = String(store?.name ?? '').trim();
    const branchName = String(store?.branch_name ?? '').trim();
    const fullKey = normalizeStoreMatchKey(fullName);
    const nameKey = normalizeStoreMatchKey(name);
    const branchKey = normalizeStoreMatchKey(branchName);

    let score = 0;

    if (fullKey && rawKey === fullKey) {
      score = 1000;
    } else if (fullKey && fullKey.length >= 2 && (rawKey.includes(fullKey) || fullKey.includes(rawKey))) {
      const overlapLen = Math.min(rawKey.length, fullKey.length);
      score = 700 + overlapLen * 5;
    } else if (
      nameKey &&
      nameKey.length >= 2 &&
      branchKey &&
      branchKey.length >= 2 &&
      rawKey.includes(nameKey) &&
      rawKey.includes(branchKey)
    ) {
      score = 650 + (nameKey.length + branchKey.length) * 3;
    } else if (nameKey && rawKey === nameKey) {
      score = 500 + nameKey.length;
    } else if (nameKey && nameKey.length >= 2 && (rawKey.includes(nameKey) || nameKey.includes(rawKey))) {
      const overlapLen = Math.min(rawKey.length, nameKey.length);
      score = 300 + overlapLen * 4;
      if (branchKey && branchKey.length >= 2) {
        const remainder = rawKey.includes(nameKey) ? rawKey.replace(nameKey, '') : '';
        if (rawKey.includes(branchKey)) {
          score += 300;
        } else if (remainder.length >= 2 && branchKey.includes(remainder)) {
          score += 220 + remainder.length * 4;
        }
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestStore = store;
    }
  }

  return bestScore > 0 ? bestStore : null;
}

/**
 * AI 解析結果の store_name を stores マスタで解決する。
 * 一致すればマスタの full_name、一致しなければ元の store_name を返す。
 */
export function resolveStoreNameWithMaster(rawStoreName, stores = []) {
  const trimmed = String(rawStoreName ?? '').trim();
  if (!trimmed) {
    return { storeName: '', matchedStore: null };
  }
  const matchedStore = matchStoreFromMaster(trimmed, stores);
  if (matchedStore && matchedStore.full_name) {
    return {
      storeName: matchedStore.full_name,
      matchedStore
    };
  }
  return {
    storeName: trimmed,
    matchedStore: null
  };
}

/**
 * stores マスタから入力クエリに一致する店舗を絞り込む（空欄時は先頭 limit 件）。
 */
export function filterStoresByQuery(stores = [], query = '', limit = 8) {
  if (!Array.isArray(stores) || stores.length === 0) return [];
  const qKey = normalizeStoreMatchKey(query);
  if (!qKey) {
    return stores.slice(0, limit);
  }

  const matched = stores.filter((s) => {
    const hay = normalizeStoreMatchKey(`${s.full_name || ''} ${s.name || ''} ${s.branch_name || ''} ${s.city || ''}`);
    return hay.includes(qKey);
  });
  return matched.slice(0, limit);
}

/**
 * categories 選択値で products マスタを絞り込む。
 */
export function filterProductsByCategory(products = [], categoryId = '') {
  if (!Array.isArray(products) || products.length === 0) return [];
  if (categoryId === '' || categoryId === null || categoryId === undefined) {
    return products;
  }
  const target = String(categoryId);
  return products.filter((p) => String(p.category_id ?? '') === target);
}

/**
 * 基本品名から products マスタのレコードを検索する（表記ゆれ吸収）。
 */
export function findProductInMaster(standardName, products = []) {
  const key = normalizeStandardNameKey(standardName);
  if (!key || !Array.isArray(products) || products.length === 0) return null;
  return products.find((p) => normalizeStandardNameKey(p.name) === key) || null;
}
