import React, { useState, useRef, useEffect } from 'react';
import { resizeAndConvertToBase64 } from '../utils/imageProcessor.js';
import { getCurrentUser } from '../auth.js';
import {
  createPriceRecordsBulk,
  fetchStandardNameOptions,
  dedupeStandardNames,
  suggestMasterCandidates,
  normalizeStandardNameKey,
  REPRESENTATIVE_STANDARD_NAMES
} from '../records.js';
import {
  COMMON_UNITS,
  calculatePricePer100g,
  formatUnitPrice,
  formatAmountAndUnit,
  normalizeWeightUnit
} from '../utils/unitPrice.js';
import {
  fetchMasterData,
  resolveStoreNameWithMaster,
  filterStoresByQuery,
  findProductInMaster,
  normalizeStoreMatchKey
} from '../masters.js';

const ANALYZE_ENDPOINT = '/.netlify/functions/analyze-flyer';

/**
 * ReceiptFlyerScanner Component
 * チラシ・レシートのAI自動読み取り・編集・一括登録UIコンポーネント (React版)
 *
 * @param {Object} props
 * @param {Function} [props.onRegistered] 登録完了時のコールバック（価格一覧再読み込みなど）
 * @param {Function} [props.onToast] トースト通知コールバック
 * @param {Function} [props.onRequireLogin] ログイン要求コールバック
 */
export default function ReceiptFlyerScanner({
  masterData: externalMasterData,
  onRegistered,
  onToast = (msg) => alert(msg),
  onRequireLogin
}) {
  const fileInputRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState('AIが読み取り中...');
  const [scanResult, setScanResult] = useState(null); // { document_type, store_name, store_matched_note, purchase_date, previewUrl, items: [] }
  const [isTaxIncluded, setIsTaxIncluded] = useState(true);
  const [isSale, setIsSale] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [storeError, setStoreError] = useState('');
  const [fetchedMasterData, setFetchedMasterData] = useState({
    categories: [],
    stores: [],
    products: []
  });
  const [standardNameOptions, setStandardNameOptions] = useState({
    masterNames: REPRESENTATIVE_STANDARD_NAMES,
    recordNames: [],
    allNames: REPRESENTATIVE_STANDARD_NAMES
  });

  const activeMasterData = {
    categories:
      externalMasterData?.categories?.length ? externalMasterData.categories : fetchedMasterData.categories,
    stores:
      externalMasterData?.stores?.length ? externalMasterData.stores : fetchedMasterData.stores,
    products:
      externalMasterData?.products?.length ? externalMasterData.products : fetchedMasterData.products
  };

  const loadStandardOptions = async () => {
    const [opts, masters] = await Promise.all([
      fetchStandardNameOptions(),
      fetchMasterData()
    ]);
    setFetchedMasterData({
      categories: masters.categories || [],
      stores: masters.stores || [],
      products: masters.products || []
    });
    const productNames = dedupeStandardNames((masters.products || []).map((p) => p.name));
    const masterNames = productNames.length
      ? productNames
      : opts.masterNames?.length
        ? opts.masterNames
        : REPRESENTATIVE_STANDARD_NAMES;
    const recordNames = opts.recordNames || [];
    setStandardNameOptions({
      masterNames,
      recordNames,
      allNames: dedupeStandardNames([...masterNames, ...recordNames])
    });
    return masters;
  };

  useEffect(() => {
    loadStandardOptions();
  }, []);

  // ファイル選択 & AI解析
  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (fileInputRef.current) fileInputRef.current.value = '';
    if (!file) return;

    const user = getCurrentUser();
    if (!user) {
      onToast('読み取り・登録にはログインが必要です');
      onRequireLogin?.();
      return;
    }

    setScanResult(null);
    setLoading(true);
    setLoadingText('画像を最適化中...');

    try {
      const [{ imageBase64, mimeType, previewUrl }, latestMasters] = await Promise.all([
        resizeAndConvertToBase64(file),
        loadStandardOptions()
      ]);
      setLoadingText('AIが読み取り中...');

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

      if (!res.ok) {
        throw new Error(data?.error || `解析に失敗しました (HTTP ${res.status})`);
      }

      const isReceipt = data.document_type === 'receipt';
      setIsTaxIncluded(isReceipt);
      setIsSale(!isReceipt);

      const items = Array.isArray(data.items) && data.items.length > 0
        ? data.items.map((it) => {
            const productName = it.product_name || it.item_name || '';
            const standardName = (it.standard_name || '').trim();
            const candidates = Array.isArray(it.standard_name_candidates)
              ? dedupeStandardNames(it.standard_name_candidates).slice(0, 3)
              : [];
            const needsReview = Boolean(it.needs_review) || !standardName;
            return {
              product_name: productName,
              standard_name: standardName,
              needs_review: needsReview,
              show_candidates: needsReview || candidates.length > 0,
              standard_name_candidates: candidates,
              price: it.price !== undefined && it.price !== null ? String(it.price) : '',
              amount: it.amount !== undefined && it.amount !== null ? String(it.amount) : '',
              unit: it.unit !== undefined && it.unit !== null ? String(it.unit).trim() : '',
              amount_auto_filled: false,
              unit_auto_filled: false,
              error: false
            };
          })
        : [
            {
              product_name: '',
              standard_name: '',
              needs_review: true,
              show_candidates: true,
              standard_name_candidates: [],
              price: '',
              amount: '',
              unit: '',
              amount_auto_filled: false,
              unit_auto_filled: false,
              error: false
            }
          ];

      const storesForMatch =
        externalMasterData?.stores?.length ? externalMasterData.stores : latestMasters?.stores || [];
      const rawAiStore = String(data.store_name || '').trim();
      const { storeName: resolvedStoreName, matchedStore } = resolveStoreNameWithMaster(
        rawAiStore,
        storesForMatch
      );
      const storeMatchedNote =
        matchedStore && rawAiStore
          ? matchedStore.full_name !== rawAiStore
            ? `AI読み取り「${rawAiStore}」→ マスタ店舗を自動セット`
            : 'マスタ店舗と一致しました'
          : '';

      setScanResult({
        document_type: isReceipt ? 'receipt' : 'flyer',
        store_name: resolvedStoreName,
        store_matched_note: storeMatchedNote,
        purchase_date: data.purchase_date || '',
        previewUrl,
        items
      });
      setStoreError('');
    } catch (err) {
      console.error('Scan failed:', err);
      onToast(err.message || '読み取りに失敗しました');
    } finally {
      setLoading(false);
    }
  };

  // 商品行の追加
  const handleAddItem = () => {
    if (!scanResult) return;
    setScanResult((prev) => ({
      ...prev,
      items: [
        ...prev.items,
        {
          product_name: '',
          standard_name: '',
          needs_review: true,
          show_candidates: true,
          standard_name_candidates: [],
          price: '',
          amount: '',
          unit: '',
          amount_auto_filled: false,
          unit_auto_filled: false,
          error: false
        }
      ]
    }));
  };

  // 商品行の削除
  const handleDeleteItem = (index) => {
    if (!scanResult) return;
    setScanResult((prev) => ({
      ...prev,
      items: prev.items.filter((_, idx) => idx !== index)
    }));
  };

  // 商品行の変更
  const handleItemChange = (index, field, value) => {
    if (!scanResult) return;
    setScanResult((prev) => {
      const newItems = [...prev.items];
      const current = newItems[index];
      const next = { ...current, [field]: value, error: false };

      if (field === 'standard_name') {
        const hasValue = Boolean(String(value || '').trim());
        next.needs_review = !hasValue;
        if (!hasValue) next.show_candidates = true;
        const matchedProduct = findProductInMaster(value, activeMasterData.products);
        if (matchedProduct && matchedProduct.amount !== null && matchedProduct.unit) {
          if (!String(current.amount ?? '').trim() || current.amount_auto_filled) {
            next.amount = String(matchedProduct.amount);
            next.amount_auto_filled = true;
          }
          if (!String(current.unit ?? '').trim() || current.unit_auto_filled) {
            next.unit = matchedProduct.unit;
            next.unit_auto_filled = true;
          }
        }
      } else if (field === 'amount') {
        next.amount_auto_filled = false;
      } else if (field === 'unit') {
        next.unit_auto_filled = false;
      }

      newItems[index] = next;
      return { ...prev, items: newItems };
    });
  };

  // 候補チップ表示の切り替え
  const handleToggleCandidates = (index) => {
    if (!scanResult) return;
    setScanResult((prev) => {
      const newItems = [...prev.items];
      const current = newItems[index];
      newItems[index] = {
        ...current,
        show_candidates: !current.show_candidates
      };
      return { ...prev, items: newItems };
    });
  };

  // 候補チップから基本品名を選択（products マスタに amount/unit があれば空欄時補完）
  const handleSelectStandardName = (index, value) => {
    if (!scanResult || !value) return;
    const matchedProduct = findProductInMaster(value, activeMasterData.products);
    setScanResult((prev) => {
      const newItems = [...prev.items];
      const current = newItems[index];
      const next = {
        ...current,
        standard_name: value,
        needs_review: false,
        error: false
      };

      if (matchedProduct && matchedProduct.amount !== null && matchedProduct.unit) {
        if (!String(current.amount ?? '').trim() || current.amount_auto_filled) {
          next.amount = String(matchedProduct.amount);
          next.amount_auto_filled = true;
        }
        if (!String(current.unit ?? '').trim() || current.unit_auto_filled) {
          next.unit = matchedProduct.unit;
          next.unit_auto_filled = true;
        }
      }

      newItems[index] = next;
      return { ...prev, items: newItems };
    });
  };

  // キャンセル
  const handleCancel = () => {
    setScanResult(null);
    setStoreError('');
  };

  // まとめて登録
  const handleRegisterAll = async () => {
    if (!scanResult) return;
    const user = getCurrentUser();
    if (!user) {
      onToast('ログインしてください');
      onRequireLogin?.();
      return;
    }

    const storeName = (scanResult.store_name || '').trim();
    if (!storeName) {
      setStoreError('店舗名を入力してください');
      return;
    }

    const validRows = scanResult.items.filter(
      (it) => it.product_name.trim() || String(it.price).trim()
    );

    if (validRows.length === 0) {
      onToast('登録する商品がありません');
      return;
    }

    setSubmitting(true);
    const memo = scanResult.document_type === 'receipt' ? 'AI読み取り（レシート）' : 'AI読み取り（チラシ）';
    const confirmedAt = scanResult.purchase_date || new Date().toISOString().split('T')[0];

    const records = validRows.map((it) => {
      const productName = it.product_name.trim();
      const standardName = (it.standard_name || '').trim() || productName;
      return {
        product_name: productName,
        standard_name: standardName,
        price: it.price,
        amount: it.amount ?? '',
        unit: it.unit ?? '',
        store_name: storeName,
        is_tax_included: isTaxIncluded,
        is_sale: isSale,
        memo,
        confirmed_at: confirmedAt
      };
    });

    try {
      const result = await createPriceRecordsBulk(records);
      if (result.error) {
        if (result.invalidRows) {
          setScanResult((prev) => {
            const nextItems = [...prev.items];
            result.invalidRows.forEach(({ index }) => {
              if (nextItems[index]) nextItems[index].error = true;
            });
            return { ...prev, items: nextItems };
          });
          onToast('赤枠の商品名・価格を確認してください');
        } else {
          onToast('登録に失敗しました: ' + result.error);
        }
        return;
      }

      onToast(`${records.length}件の価格をまとめて登録しました！`);
      setScanResult(null);
      await loadStandardOptions();
      if (onRegistered) {
        await onRegistered();
      }
    } catch (err) {
      console.error('Registration error:', err);
      onToast('登録エラーが発生しました');
    } finally {
      setSubmitting(false);
    }
  };

  const reviewCount = scanResult
    ? scanResult.items.filter((it) => it.needs_review || !String(it.standard_name || '').trim()).length
    : 0;

  return (
    <div className="card scan-card" id="scan-card">
      <datalist id="react-standard-name-options">
        {standardNameOptions.allNames.map((name) => (
          <option key={name} value={name} />
        ))}
      </datalist>
      <datalist id="react-store-name-options">
        {activeMasterData.stores.map((store) => (
          <option key={store.id || store.full_name} value={store.full_name} />
        ))}
      </datalist>
      <datalist id="react-unit-options">
        {COMMON_UNITS.map((unit) => (
          <option key={unit} value={unit} />
        ))}
      </datalist>

      <h2 className="scan-title">
        <svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" style={{ color: 'var(--primary)' }}>
          <path d="M3 7V5a2 2 0 0 1 2-2h2" />
          <path d="M17 3h2a2 2 0 0 1 2 2v2" />
          <path d="M21 17v2a2 2 0 0 1-2 2h-2" />
          <path d="M7 21H5a2 2 0 0 1-2-2v-2" />
          <line x1="7" x2="17" y1="12" y2="12" />
        </svg>
        チラシ・レシートをAIで読み取り
      </h2>
      <p className="scan-desc">
        撮影または画像を選ぶと、商品名・基本品名・価格を自動で読み取ってまとめて登録できます。
      </p>

      {/* 画像選択ボタン */}
      <label className={`scan-select-btn ${loading ? 'disabled' : ''}`}>
        <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
          <circle cx="12" cy="13" r="3" />
        </svg>
        <span>撮影 / 画像を選択</span>
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          hidden
          disabled={loading}
          onChange={handleFileChange}
        />
      </label>

      {/* ローディング表示 */}
      {loading && (
        <div className="scan-loading" style={{ display: 'flex' }} role="status">
          <div className="scan-spinner"></div>
          <span>{loadingText}</span>
        </div>
      )}

      {/* 解析結果 & 編集フォーム */}
      {scanResult && (
        <div className="scan-result" style={{ display: 'block' }}>
          <div className="scan-result-header">
            {scanResult.previewUrl && (
              <img
                src={scanResult.previewUrl}
                alt="読み取った画像のプレビュー"
                className="scan-preview"
              />
            )}
            <div className="scan-meta">
              <span className={`scan-type-badge ${scanResult.document_type}`}>
                {scanResult.document_type === 'receipt' ? 'レシート' : 'チラシ'}
              </span>
              {scanResult.purchase_date && (
                <span className="scan-date">購入日: {scanResult.purchase_date}</span>
              )}
            </div>
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="react-scan-store-name">
              店舗名 <span className="required-mark">*</span>
            </label>
            <div className="store-name-controls">
              <input
                id="react-scan-store-name"
                type="text"
                className={`form-input ${storeError ? 'input-error' : ''}`}
                list="react-store-name-options"
                maxLength={100}
                autoComplete="off"
                placeholder="例: サンエー 浦添西海岸パルコシティ店"
                value={scanResult.store_name}
                onChange={(e) => {
                  setStoreError('');
                  setScanResult({
                    ...scanResult,
                    store_name: e.target.value,
                    store_matched_note: ''
                  });
                }}
              />
              <select
                className="form-select store-name-select"
                aria-label="登録済み店舗から選択"
                value={
                  activeMasterData.stores.find(
                    (s) =>
                      normalizeStoreMatchKey(s.full_name) ===
                      normalizeStoreMatchKey(scanResult.store_name)
                  )?.full_name || ''
                }
                onChange={(e) => {
                  if (!e.target.value) return;
                  setStoreError('');
                  setScanResult({
                    ...scanResult,
                    store_name: e.target.value,
                    store_matched_note: ''
                  });
                }}
              >
                <option value="">店舗を選択</option>
                {activeMasterData.stores.map((store) => (
                  <option key={store.id || store.full_name} value={store.full_name}>
                    {store.full_name}
                  </option>
                ))}
              </select>
            </div>
            {scanResult.store_matched_note && (
              <div className="master-match-note">{scanResult.store_matched_note}</div>
            )}
            {activeMasterData.stores.length > 0 && (() => {
              const currentStoreKey = normalizeStoreMatchKey(scanResult.store_name);
              const filteredStores = filterStoresByQuery(
                activeMasterData.stores,
                scanResult.store_name,
                8
              );
              const storeChips =
                filteredStores.length > 0 ? filteredStores : activeMasterData.stores.slice(0, 8);
              return (
                <div className="form-candidate-chips" style={{ display: 'flex' }}>
                  <span className="candidate-group-label">よく使う店舗（タップで選択）:</span>
                  <div className="candidate-chips-list">
                    {storeChips.map((store) => {
                      const isActive =
                        Boolean(currentStoreKey) &&
                        normalizeStoreMatchKey(store.full_name) === currentStoreKey;
                      return (
                        <button
                          key={store.id || store.full_name}
                          type="button"
                          className={`candidate-chip store-candidate ${isActive ? 'active' : ''}`}
                          onClick={() => {
                            setStoreError('');
                            setScanResult({
                              ...scanResult,
                              store_name: store.full_name,
                              store_matched_note: ''
                            });
                          }}
                        >
                          {store.full_name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })()}
            {storeError && <div className="error-text">{storeError}</div>}
          </div>

          <div className="toggle-group">
            <label className={`toggle-chip ${isTaxIncluded ? 'active' : ''}`}>
              <input
                type="checkbox"
                checked={isTaxIncluded}
                onChange={(e) => setIsTaxIncluded(e.target.checked)}
              />
              税込価格
            </label>
            <label className={`toggle-chip ${isSale ? 'active-sale' : ''}`}>
              <input
                type="checkbox"
                checked={isSale}
                onChange={(e) => setIsSale(e.target.checked)}
              />
              特売・セール
            </label>
          </div>

          <div className="scan-items-header">
            <span>読み取った商品</span>
            <span>
              {scanResult.items.length}件
              {reviewCount > 0 && (
                <span className="review-count-pill"> 要確認 {reviewCount}件</span>
              )}
            </span>
          </div>

          <div className="scan-items-list">
            {scanResult.items.map((it, idx) => {
              const isNeedsReview = Boolean(it.needs_review) || !String(it.standard_name || '').trim();
              const currentStdKey = normalizeStandardNameKey(it.standard_name);
              const aiCandidates = dedupeStandardNames(it.standard_name_candidates || []).slice(0, 3);
              const aiKeySet = new Set(aiCandidates.map(normalizeStandardNameKey));
              const masterCandidates = suggestMasterCandidates(
                it.product_name,
                it.standard_name,
                standardNameOptions.masterNames,
                6
              ).filter((name) => !aiKeySet.has(normalizeStandardNameKey(name)));

              const trimmedUnit = String(it.unit ?? '').trim();
              const matchedUnitSelectValue =
                normalizeWeightUnit(trimmedUnit) ||
                COMMON_UNITS.find((u) => u === trimmedUnit || u.toLowerCase() === trimmedUnit.toLowerCase()) ||
                '';
              const per100g = calculatePricePer100g(it.price, it.amount, it.unit);
              const showCandidatesArea = Boolean(it.show_candidates);

              return (
                <div key={idx} className={`scan-item-row ${isNeedsReview ? 'needs-review' : ''}`}>
                  {isNeedsReview && (
                    <div className="scan-review-banner" style={{ display: 'flex' }}>
                      <span className="review-badge">要確認</span>
                      <span className="review-hint">
                        基本品名を候補から選択するか、新しく入力してください
                      </span>
                    </div>
                  )}

                  <div className="scan-item-main">
                    <input
                      type="text"
                      className={`form-input scan-item-name ${it.error ? 'input-error' : ''}`}
                      placeholder="具体的な商品名（例: 元気牛乳 1000ml）"
                      maxLength={100}
                      value={it.product_name}
                      onChange={(e) => handleItemChange(idx, 'product_name', e.target.value)}
                      aria-label="商品名"
                    />
                    <div className="scan-item-price-wrap">
                      <input
                        type="number"
                        className={`form-input scan-item-price ${it.error ? 'input-error' : ''}`}
                        placeholder="価格"
                        min="1"
                        step="1"
                        inputMode="numeric"
                        value={it.price}
                        onChange={(e) => handleItemChange(idx, 'price', e.target.value)}
                        aria-label="価格（円）"
                      />
                      <span className="scan-yen">円</span>
                    </div>
                    <button
                      type="button"
                      className="scan-item-delete"
                      onClick={() => handleDeleteItem(idx)}
                      aria-label="行削除"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M3 6h18" />
                        <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
                        <path d="M8 6V4c0-1 1-2 1-2h6c1 0 1 1 1 2v2" />
                      </svg>
                    </button>
                  </div>

                  <div className="scan-item-unit-row">
                    <span className="scan-standard-label">内容量・単位</span>
                    <div className="scan-amount-unit-controls">
                      <input
                        type="number"
                        className={`form-input scan-item-amount ${it.error ? 'input-error' : ''}`}
                        placeholder="内容量 (例: 200)"
                        min="0.01"
                        step="any"
                        inputMode="decimal"
                        value={it.amount ?? ''}
                        onChange={(e) => handleItemChange(idx, 'amount', e.target.value)}
                        aria-label="内容量"
                      />
                      <input
                        type="text"
                        className={`form-input scan-item-unit ${it.error ? 'input-error' : ''}`}
                        list="react-unit-options"
                        placeholder="単位 (g, kg等)"
                        maxLength={20}
                        autoComplete="off"
                        value={it.unit ?? ''}
                        onChange={(e) => handleItemChange(idx, 'unit', e.target.value)}
                        aria-label="単位"
                      />
                      <select
                        className="form-select scan-item-unit-select"
                        aria-label="よく使う単位から選択"
                        value={matchedUnitSelectValue}
                        onChange={(e) => handleItemChange(idx, 'unit', e.target.value)}
                      >
                        <option value="">単位選択</option>
                        {COMMON_UNITS.map((unit) => (
                          <option key={unit} value={unit}>
                            {unit}
                          </option>
                        ))}
                      </select>
                    </div>
                    {per100g !== null && (
                      <div className="unit-price-preview scan-unit-price-preview">
                        100gあたり 約{formatUnitPrice(per100g)}円
                      </div>
                    )}
                  </div>

                  <div className="scan-item-standard-row">
                    <div className="scan-standard-header">
                      <span className="scan-standard-label">基本品名</span>
                      <button
                        type="button"
                        className="scan-toggle-candidates-btn"
                        onClick={() => handleToggleCandidates(idx)}
                      >
                        {showCandidatesArea ? '候補を隠す' : '候補から選ぶ'}
                      </button>
                    </div>
                    <input
                      type="text"
                      className="form-input scan-item-standard"
                      list="react-standard-name-options"
                      placeholder="例: 牛乳（空欄時は商品名を使用）"
                      maxLength={100}
                      autoComplete="off"
                      value={it.standard_name}
                      onChange={(e) => handleItemChange(idx, 'standard_name', e.target.value)}
                      aria-label="基本品名"
                    />
                  </div>

                  {showCandidatesArea && (
                    <div className="scan-candidates-area" style={{ display: 'flex' }}>
                      {aiCandidates.length > 0 && (
                        <div className="candidate-chip-group">
                          <span className="candidate-group-label">AI候補:</span>
                          <div className="candidate-chips-list">
                            {aiCandidates.map((cand) => {
                              const isActive =
                                Boolean(currentStdKey) &&
                                normalizeStandardNameKey(cand) === currentStdKey;
                              return (
                                <button
                                  key={cand}
                                  type="button"
                                  className={`candidate-chip ai-candidate ${isActive ? 'active' : ''}`}
                                  onClick={() => handleSelectStandardName(idx, cand)}
                                >
                                  {cand}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      {masterCandidates.length > 0 && (
                        <div className="candidate-chip-group">
                          <span className="candidate-group-label">マスタ候補:</span>
                          <div className="candidate-chips-list">
                            {masterCandidates.map((cand) => {
                              const isActive =
                                Boolean(currentStdKey) &&
                                normalizeStandardNameKey(cand) === currentStdKey;
                              const prod = findProductInMaster(cand, activeMasterData.products);
                              const volHint =
                                prod && prod.amount !== null && prod.unit
                                  ? formatAmountAndUnit(prod.amount, prod.unit)
                                  : '';
                              return (
                                <button
                                  key={cand}
                                  type="button"
                                  className={`candidate-chip master-candidate ${isActive ? 'active' : ''}`}
                                  onClick={() => handleSelectStandardName(idx, cand)}
                                >
                                  {cand}
                                  {volHint && <span className="chip-unit-hint">{volHint}</span>}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      )}

                      <div className="candidate-free-hint">
                        候補にない場合は上の基本品名欄へ直接入力できます
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <button
            type="button"
            className="btn-secondary scan-add-row"
            onClick={handleAddItem}
          >
            ＋ 行を追加
          </button>

          <div className="scan-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={handleCancel}
              disabled={submitting}
            >
              キャンセル
            </button>
            <button
              type="button"
              className="btn-primary"
              onClick={handleRegisterAll}
              disabled={submitting || scanResult.items.length === 0}
            >
              {submitting ? '登録中...' : 'まとめて登録'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
