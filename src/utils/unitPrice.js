/**
 * 単位の正規化と 100g あたり単価計算・比較用ヘルパー
 */

export const COMMON_UNITS = ['g', 'kg', '個', 'パック', '本', 'ml', 'L'];

/**
 * 重量単位（g / kg）を全角・半角・大文字小文字・カナ表記ゆれを含めて正規化する。
 * 該当しない場合は null を返す。
 *
 * @param {string|null|undefined} unit
 * @returns {'g'|'kg'|null}
 */
export function normalizeWeightUnit(unit) {
  if (unit === null || unit === undefined) return null;
  const normalized = String(unit)
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '');

  if (!normalized) return null;

  if (['g', 'g.', 'gram', 'grams', 'グラム', 'ぐらむ'].includes(normalized)) {
    return 'g';
  }
  if (['kg', 'kg.', 'kilogram', 'kilograms', 'キログラム', 'きろぐらむ', 'キロ', 'きろ'].includes(normalized)) {
    return 'kg';
  }
  return null;
}

/**
 * DB 保存用に単位文字列を整形する（空文字は null、重量単位は 'g' / 'kg' に正規化）。
 *
 * @param {string|null|undefined} unit
 * @returns {string|null}
 */
export function normalizeUnitForStorage(unit) {
  if (unit === null || unit === undefined) return null;
  const trimmed = String(unit).trim();
  if (!trimmed) return null;
  const weightUnit = normalizeWeightUnit(trimmed);
  if (weightUnit) return weightUnit;
  return trimmed;
}

/**
 * 内容量の入力値を数値へ変換する。
 * 空欄時は null、不正な値（非数値・0以下）の場合は NaN を返す。
 *
 * @param {number|string|null|undefined} amount
 * @returns {number|null}
 */
export function parseAmountValue(amount) {
  if (amount === null || amount === undefined) return null;
  const raw = String(amount).normalize('NFKC').trim();
  if (raw === '') return null;
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) return Number.NaN;
  return num;
}

/**
 * 内容量と単位からグラム数へ換算する。重量単位 (g / kg) 以外または無効値の場合は null。
 *
 * @param {number|string|null|undefined} amount
 * @param {string|null|undefined} unit
 * @returns {number|null}
 */
export function convertToGrams(amount, unit) {
  const weightUnit = normalizeWeightUnit(unit);
  if (!weightUnit) return null;
  const numAmount = parseAmountValue(amount);
  if (numAmount === null || Number.isNaN(numAmount) || numAmount <= 0) return null;
  return weightUnit === 'kg' ? numAmount * 1000 : numAmount;
}

/**
 * 100g あたりの単価を算出する: (price / grams) * 100
 * 算出できない場合は null を返す。
 *
 * @param {number|string|null|undefined} price
 * @param {number|string|null|undefined} amount
 * @param {string|null|undefined} unit
 * @returns {number|null}
 */
export function calculatePricePer100g(price, amount, unit) {
  if (price === null || price === undefined || String(price).trim() === '') return null;
  const numPrice = Number(String(price).normalize('NFKC').trim());
  if (!Number.isFinite(numPrice) || numPrice <= 0) return null;

  const grams = convertToGrams(amount, unit);
  if (!grams || grams <= 0) return null;

  return (numPrice / grams) * 100;
}

/**
 * 100g 単価を見やすくフォーマットする（小数第1位まで、整数なら小数部なし）。
 *
 * @param {number|null|undefined} value
 * @returns {string}
 */
export function formatUnitPrice(value) {
  if (value === null || value === undefined || !Number.isFinite(value)) return '';
  const rounded = Math.round(value * 10) / 10;
  if (Number.isInteger(rounded)) {
    return rounded.toLocaleString('ja-JP');
  }
  return rounded.toLocaleString('ja-JP', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1
  });
}

/**
 * 内容量の数値を読みやすく整形する（例: 200 -> "200", 1.5 -> "1.5"）。
 *
 * @param {number|string|null|undefined} amount
 * @returns {string}
 */
export function formatAmount(amount) {
  const num = parseAmountValue(amount);
  if (num === null || Number.isNaN(num)) return '';
  if (Number.isInteger(num)) {
    return num.toLocaleString('ja-JP');
  }
  return Number(num.toFixed(3)).toLocaleString('ja-JP', { maximumFractionDigits: 3 });
}

/**
 * 内容量と単位を組み合わせた表示文字列を返す（例: "200g", "1.5kg", "10個"）。
 *
 * @param {number|string|null|undefined} amount
 * @param {string|null|undefined} unit
 * @returns {string}
 */
export function formatAmountAndUnit(amount, unit) {
  const formattedAmount = formatAmount(amount);
  const trimmedUnit = unit !== null && unit !== undefined ? String(unit).trim() : '';
  if (formattedAmount && trimmedUnit) {
    return `${formattedAmount}${trimmedUnit}`;
  }
  if (formattedAmount) return formattedAmount;
  if (trimmedUnit) return trimmedUnit;
  return '';
}

/**
 * 同一基本品名グループ内のレコードを並び替え、底値判定を行う。
 * - 100g 単価が算出できるレコードが1件以上ある場合:
 *   100g 単価ありのレコードを先頭に置き、100g単価(税込換算)が安い順に並び替え、最安に底値フラグを付与。
 *   100g 単価が算出できないレコードは後ろに配置し、底値判定対象外とする。
 * - 100g 単価が算出できるレコードがない場合:
 *   従来どおり税込換算総額が安い順に並び替え、最安に底値フラグを付与。
 *
 * @param {Array<Object>} records
 * @param {(record: Object) => number} getTaxIncludedPriceFn
 */
export function sortAndEvaluateGroupRecords(records, getTaxIncludedPriceFn) {
  if (!Array.isArray(records) || records.length === 0) {
    return {
      mode: 'total',
      lowestValue: null,
      hasMixedUnits: false,
      items: []
    };
  }

  const evaluated = records.map((rec) => {
    const taxIncPrice = getTaxIncludedPriceFn(rec);
    const rawPer100g = calculatePricePer100g(rec.price, rec.amount, rec.unit);
    const taxIncPer100g = calculatePricePer100g(taxIncPrice, rec.amount, rec.unit);
    return {
      record: rec,
      taxIncPrice,
      rawPer100g,
      taxIncPer100g,
      hasPer100g: taxIncPer100g !== null,
      isLowest: false
    };
  });

  const dateDescCompare = (a, b) => {
    const da = new Date(a.record.confirmed_at || a.record.created_at || 0).getTime();
    const db = new Date(b.record.confirmed_at || b.record.created_at || 0).getTime();
    return db - da;
  };

  const withPer100g = evaluated.filter((item) => item.hasPer100g);
  const withoutPer100g = evaluated.filter((item) => !item.hasPer100g);

  if (withPer100g.length > 0) {
    withPer100g.sort(
      (a, b) =>
        (a.taxIncPer100g - b.taxIncPer100g) ||
        (a.rawPer100g - b.rawPer100g) ||
        dateDescCompare(a, b)
    );
    withoutPer100g.sort(
      (a, b) =>
        (a.taxIncPrice - b.taxIncPrice) ||
        (a.record.price - b.record.price) ||
        dateDescCompare(a, b)
    );

    const lowestValue = withPer100g[0].taxIncPer100g;
    withPer100g.forEach((item) => {
      item.isLowest = Math.abs(item.taxIncPer100g - lowestValue) < 1e-6;
    });

    return {
      mode: 'per100g',
      lowestValue,
      hasMixedUnits: withoutPer100g.length > 0,
      items: [...withPer100g, ...withoutPer100g]
    };
  }

  evaluated.sort(
    (a, b) =>
      (a.taxIncPrice - b.taxIncPrice) ||
      (a.record.price - b.record.price) ||
      dateDescCompare(a, b)
  );
  const lowestValue = evaluated[0].taxIncPrice;
  evaluated.forEach((item) => {
    item.isLowest = item.taxIncPrice === lowestValue;
  });

  return {
    mode: 'total',
    lowestValue,
    hasMixedUnits: false,
    items: evaluated
  };
}
