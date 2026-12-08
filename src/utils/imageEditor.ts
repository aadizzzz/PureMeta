import { ScrubOptions } from '../types/metadata';
import { extractCleanedExifPayload } from './aiMetadataScrubber';

export type EditFormat = 'jpeg' | 'png' | 'webp';

export interface EditFilters {
  brightness: number; // 1 = neutral (0.25–2)
  contrast: number; // 1 = neutral (0.25–2)
  saturation: number; // 1 = neutral (0–2.5)
}

export interface EditParams {
  originalBytes: Uint8Array;
  sourceUrl: string;
  /** Source-image pixel rect: {x, y, w, h}. null = full frame. */
  crop: { x: number; y: number; w: number; h: number } | null;
  scale: number; // 0.1–10
  quality: number; // 0.1–1 (JPEG/WebP only)
  format: EditFormat;
  attachExif: boolean;
  rotateDeg: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  filters: EditFilters | null;
  scrubOptions: ScrubOptions;
}

export interface EditResult {
  blob: Blob;
  bytes: Uint8Array;
  width: number;
  height: number;
  exifReinserted: boolean;
  format: EditFormat;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function insertJpegSegmentAfterApp0(bytes: Uint8Array, segment: Uint8Array): Uint8Array {
  // Find APP0 (FF E0) and insert after it; otherwise insert right after SOI
  let insertPos = 2;
  if (bytes.length >= 4 && bytes[2] === 0xff && bytes[3] === 0xe0) {
    const app0Len = (bytes[4] << 8) | bytes[5];
    insertPos = 4 + app0Len;
  }
  return concatBytes([bytes.subarray(0, insertPos), segment, bytes.subarray(insertPos)]);
}

function insertPngChunkAfterIHDR(bytes: Uint8Array, chunk: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdrDataLen = view.getUint32(8, false);
  const insertPos = 8 + 12 + ihdrDataLen;
  return concatBytes([bytes.subarray(0, insertPos), chunk, bytes.subarray(insertPos)]);
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Could not load image for editing'));
    img.src = src;
  });
}

export async function renderEditedImage(params: EditParams): Promise<EditResult> {
  const { sourceUrl, crop, scale, quality, format, attachExif, rotateDeg, flipH, flipV, filters } = params;
  const img = await loadImage(sourceUrl);
  const naturalW = img.naturalWidth || img.width;
  const naturalH = img.naturalHeight || img.height;
  if (!naturalW || !naturalH) {
    throw new Error('Image has no dimensions');
  }

  // Clamp / default crop
  const srcX = Math.max(0, Math.min(crop?.x ?? 0, naturalW - 1));
  const srcY = Math.max(0, Math.min(crop?.y ?? 0, naturalH - 1));
  const srcW = Math.max(1, Math.min(crop?.w ?? naturalW, naturalW - srcX));
  const srcH = Math.max(1, Math.min(crop?.h ?? naturalH, naturalH - srcY));

  const win = Math.max(1, Math.round(srcW * scale));
  const hei = Math.max(1, Math.round(srcH * scale));
  const swap = rotateDeg === 90 || rotateDeg === 270;

  const canvasW = swap ? hei : win;
  const canvasH = swap ? win : hei;

  const canvas = document.createElement('canvas');
  canvas.width = canvasW;
  canvas.height = canvasH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  if (format === 'jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  if (filters && (filters.brightness !== 1 || filters.contrast !== 1 || filters.saturation !== 1)) {
    try {
      ctx.filter = `brightness(${filters.brightness}) contrast(${filters.contrast}) saturate(${filters.saturation})`;
    } catch {
      // filter unsupported — continue without it
    }
  }

  ctx.save();
  ctx.translate(canvasW / 2, canvasH / 2);
  ctx.rotate((rotateDeg * Math.PI) / 180);
  ctx.scale(flipH ? -1 : 1, flipV ? -1 : 1);
  ctx.drawImage(img, srcX, srcY, srcW, srcH, -win / 2, -hei / 2, win, hei);
  ctx.restore();
  ctx.filter = 'none';

  const mime = format === 'webp' ? 'image/webp' : format === 'png' ? 'image/png' : 'image/jpeg';
  const rawBlob = await new Promise<Blob>((resolve) => {
    canvas.toBlob((blob) => resolve(blob as Blob), mime, format === 'png' ? undefined : quality);
  });
  let rawBytes: Uint8Array = new Uint8Array(await rawBlob.arrayBuffer());

  // Optionally re-attach the verified, AI-free camera EXIF (meaningful regardless of crop/rotate)
  let exifReinserted = false;
  if (attachExif) {
    const payload = extractCleanedExifPayload(params.originalBytes, params.scrubOptions);
    if (payload) {
      if (payload.kind === 'jpeg-app1' && format === 'jpeg') {
        rawBytes = insertJpegSegmentAfterApp0(rawBytes, payload.payload);
        exifReinserted = true;
      } else if (payload.kind === 'png-exif' && format === 'png') {
        rawBytes = insertPngChunkAfterIHDR(rawBytes, payload.payload);
        exifReinserted = true;
      }
    }
  }

  const outBlob = new Blob([rawBytes.slice(0)], { type: mime });
  return {
    blob: outBlob,
    bytes: rawBytes,
    width: canvasW,
    height: canvasH,
    exifReinserted,
    format,
  };
}
