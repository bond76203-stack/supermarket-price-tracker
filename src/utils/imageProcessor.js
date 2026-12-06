/**
 * Image resize & Base64 conversion utility for AI flyer/receipt scanning.
 */

const DEFAULT_MAX_DIMENSION = 1280; // 高速転送・解析のため長辺最大1280pxに最適化
const DEFAULT_QUALITY = 0.75; // JPEG品質0.75（画質とデータサイズを両立）

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('画像を読み込めませんでした（HEIC等の場合はJPEGで撮影してください）'));
    };
    img.src = url;
  });
}

/**
 * 選択された画像ファイルをHTML5 Canvasで長辺1280px、JPEG品質0.75にリサイズ・圧縮し、
 * { imageBase64, mimeType, previewUrl } を返す。
 *
 * @param {File} file
 * @param {{ maxDimension?: number, maxEdge?: number, quality?: number }} [options]
 * @returns {Promise<{ imageBase64: string, image: string, mimeType: string, previewUrl: string }>}
 */
export async function resizeAndConvertToBase64(
  file,
  { maxDimension = DEFAULT_MAX_DIMENSION, maxEdge = maxDimension, quality = DEFAULT_QUALITY } = {}
) {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('画像ファイルを選択してください');
  }

  const img = await loadImage(file);
  const srcW = img.naturalWidth;
  const srcH = img.naturalHeight;
  const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
  const width = Math.round(srcW * scale);
  const height = Math.round(srcH * scale);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  // JPEG has no alpha: fill white so transparent PNGs don't become black
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);

  const mimeType = 'image/jpeg';
  const previewUrl = canvas.toDataURL(mimeType, quality);
  const imageBase64 = previewUrl.split(',')[1];

  return {
    imageBase64,
    image: imageBase64, // 既存API・コードとの互換性のため保持
    mimeType,
    previewUrl
  };
}

export const processImageFile = resizeAndConvertToBase64;
export default resizeAndConvertToBase64;
