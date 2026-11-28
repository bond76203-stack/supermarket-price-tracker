import React, { useState, useRef } from 'react';
import { resizeAndConvertToBase64 } from '../utils/imageProcessor.js';
import { getSupabaseClient, getSupabaseCredentials } from '../supabase.js';
import { getCurrentUser } from '../auth.js';
import { createPriceRecordsBulk } from '../records.js';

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
  onRegistered,
  onToast = (msg) => alert(msg),
  onRequireLogin
}) {
  const fileInputRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [loadingText, setLoadingText] = useState('AIが読み取り中...');
  const [scanResult, setScanResult] = useState(null); // { document_type, store_name, purchase_date, previewUrl, items: [] }
  const [isTaxIncluded, setIsTaxIncluded] = useState(true);
  const [isSale, setIsSale] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [storeError, setStoreError] = useState('');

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
      const { imageBase64, mimeType, previewUrl } = await resizeAndConvertToBase64(file);
      setLoadingText('AIが読み取り中...（10〜20秒ほどかかります）');

      const res = await fetch(ANALYZE_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: imageBase64, mimeType })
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
        ? data.items.map((it) => ({
            product_name: it.product_name || '',
            price: it.price !== undefined ? String(it.price) : '',
            error: false
          }))
        : [{ product_name: '', price: '', error: false }];

      setScanResult({
        document_type: isReceipt ? 'receipt' : 'flyer',
        store_name: data.store_name || '',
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
      items: [...prev.items, { product_name: '', price: '', error: false }]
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
      newItems[index] = { ...newItems[index], [field]: value, error: false };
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

    const records = validRows.map((it) => ({
      product_name: it.product_name.trim(),
      price: it.price,
      store_name: storeName,
      is_tax_included: isTaxIncluded,
      is_sale: isSale,
      memo,
      confirmed_at: confirmedAt
    }));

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

  return (
    <div className="card scan-card" id="scan-card">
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
        撮影または画像を選ぶと、商品名と価格を自動で読み取ってまとめて登録できます。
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
            <input
              id="react-scan-store-name"
              type="text"
              className={`form-input ${storeError ? 'input-error' : ''}`}
              maxLength={100}
              placeholder="例: イオン 〇〇店"
              value={scanResult.store_name}
              onChange={(e) => {
                setStoreError('');
                setScanResult({ ...scanResult, store_name: e.target.value });
              }}
            />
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
            <span>{scanResult.items.length}件</span>
          </div>

          <div className="scan-items-list">
            {scanResult.items.map((it, idx) => (
              <div key={idx} className="scan-item-row">
                <input
                  type="text"
                  className={`form-input scan-item-name ${it.error ? 'input-error' : ''}`}
                  placeholder="商品名"
                  maxLength={100}
                  value={it.product_name}
                  onChange={(e) => handleItemChange(idx, 'product_name', e.target.value)}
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
            ))}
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
