import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Crop,
  RotateCw,
  FlipHorizontal2,
  FlipVertical2,
  Download,
  Loader2,
  Share2,
  Maximize2,
  Sparkles,
  Wrench,
  CheckCircle2,
  ImageIcon,
} from 'lucide-react';
import { ManagedImage, ScrubOptions } from '../types/metadata';
import { formatBytes } from '../utils/aiMetadataScrubber';
import { EditFilters, renderEditedImage, EditFormat } from '../utils/imageEditor';

interface EditPanelProps {
  image: ManagedImage;
  options: ScrubOptions;
}

type AspectPreset = 'free' | '1:1' | '4:5' | '3:2' | '16:9' | '9:16';

const ASPECT_PRESETS: { id: AspectPreset; label: string; ratio: number | null }[] = [
  { id: 'free', label: 'Free', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '3:2', label: '3:2', ratio: 3 / 2 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '9:16', label: '9:16', ratio: 9 / 16 },
];

interface EditResultState {
  url: string;
  blob: Blob;
  width: number;
  height: number;
  size: number;
  exifReinserted: boolean;
  filename: string;
}

interface DragState {
  mode: 'move' | 'resize';
  startClientX: number;
  startClientY: number;
  startCrop: { x: number; y: number; w: number; h: number };
}

const MIN_FRACTION = 0.06;
const NATURAL_MAX_W = 320;

export const EditPanel: React.FC<EditPanelProps> = ({ image, options }) => {
  const containerRef = useRef<HTMLDivElement>(null);

  const [open, setOpen] = useState(false);
  const [preset, setPreset] = useState<AspectPreset>('free');
  const [crop, setCrop] = useState({ x: 0, y: 0, w: 1, h: 1 });
  const [scale, setScale] = useState(1);
  const [customWidth, setCustomWidth] = useState('');
  const [quality, setQuality] = useState(0.92);
  const [format, setFormat] = useState<EditFormat>(() =>
    image.analysis.format === 'JPEG' ? 'jpeg' : image.analysis.format === 'PNG' ? 'png' : 'webp'
  );
  const [attachExif, setAttachExif] = useState(true);
  const [rotateDeg, setRotateDeg] = useState<0 | 90 | 180 | 270>(0);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [filters, setFilters] = useState<EditFilters>({ brightness: 1, contrast: 1, saturation: 1 });
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<EditResultState | null>(null);
  const [error, setError] = useState<string | null>(null);

  const lastImageId = useRef(image.id);
  const dragRef = useRef<DragState | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  // Reset everything when switching images
  useEffect(() => {
    if (lastImageId.current === image.id) return;
    lastImageId.current = image.id;
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    setError(null);
    setPreset('free');
    setCrop({ x: 0, y: 0, w: 1, h: 1 });
    setScale(1);
    setCustomWidth('');
    setRotateDeg(0);
    setFlipH(false);
    setFlipV(false);
    setFilters({ brightness: 1, contrast: 1, saturation: 1 });
    setFormat(image.analysis.format === 'JPEG' ? 'jpeg' : image.analysis.format === 'PNG' ? 'png' : 'webp');
  }, [image.id, image.analysis.format, result]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return () => {
      if (result) URL.revokeObjectURL(result.url);
    };
  }, [result]);

  const imgAspect =
    image.analysis.width > 0 && image.analysis.height > 0
      ? image.analysis.width / image.analysis.height
      : 4 / 3;

  const fitCropToRatio = useCallback(
    (ratio: number) => {
      const cA = imgAspect;
      let fw = 1;
      let fh = 1;
      if (cA > ratio) {
        fh = 1;
        fw = ratio / cA;
      } else {
        fw = 1;
        fh = cA / ratio;
      }
      fw = Math.min(1, fw);
      fh = Math.min(1, fh);
      setCrop({ x: (1 - fw) / 2, y: (1 - fh) / 2, w: fw, h: fh });
    },
    [imgAspect]
  );

  // Pointer handlers on the crop overlay
  const getContainerFrac = (e: { clientX: number; clientY: number }) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return { cx: 0, cy: 0, rect };
    return {
      cx: (e.clientX - rect.left) / rect.width,
      cy: (e.clientY - rect.top) / rect.height,
      rect,
    };
  };

  const startDrag = (mode: 'move' | 'resize') => (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    setDrag({
      mode,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startCrop: { ...crop },
    });
  };

  const onPointerMove = useCallback(
    (e: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const { rect } = getContainerFrac(e);
      if (!rect) return;
      const dw = (e.clientX - current.startClientX) / rect.width;
      const dh = (e.clientY - current.startClientY) / rect.height;
      const ratio = ASPECT_PRESETS.find((p) => p.id === preset)?.ratio ?? null;

      setCrop(() => {
        let { x, y, w, h } = current.startCrop;
        if (current.mode === 'move') {
          x = current.startCrop.x + dw;
          y = current.startCrop.y + dh;
          const maxX = 1 - current.startCrop.w;
          const maxY = 1 - current.startCrop.h;
          x = Math.max(0, Math.min(x, maxX));
          y = Math.max(0, Math.min(y, maxY));
          return { x, y, w, h };
        }
        // resize (keep top-left fixed)
        if (ratio) {
          let newW = Math.max(MIN_FRACTION, current.startCrop.w + dw);
          newW = Math.min(newW, 1 - current.startCrop.x);
          newW = Math.min(newW, (1 - current.startCrop.y) * ratio);
          const newH = newW / ratio;
          return { x: current.startCrop.x, y: current.startCrop.y, w: newW, h: newH };
        }
        const newW = Math.max(MIN_FRACTION, Math.min(current.startCrop.w + dw, 1 - current.startCrop.x));
        const newH = Math.max(MIN_FRACTION, Math.min(current.startCrop.h + dh, 1 - current.startCrop.y));
        return { x: current.startCrop.x, y: current.startCrop.y, w: newW, h: newH };
      });
    },
    [preset]
  );

  const onPointerUp = useCallback(() => {
    dragRef.current = null;
    setDrag(null);
  }, []);

  useEffect(() => {
    dragRef.current = drag;
    if (!drag) return;
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
    };
  }, [drag, onPointerMove, onPointerUp]);

  const handlePreset = (id: AspectPreset) => {
    setPreset(id);
    const ratio = ASPECT_PRESETS.find((p) => p.id === id)?.ratio ?? null;
    // Free mode keeps the current crop; ratio presets fit the frame to the ratio
    if (ratio) fitCropToRatio(ratio);
  };

  const outDims = (() => {
    const srcW = image.analysis.width || 1;
    const srcH = image.analysis.height || 1;
    let w = Math.round(srcW * crop.w * scale);
    let h = Math.round(srcH * crop.h * scale);
    if (rotateDeg === 90 || rotateDeg === 270) {
      const t = w;
      w = h;
      h = t;
    }
    return { w, h };
  })();

  const cropPixels = {
    x: Math.round(crop.x * image.analysis.width),
    y: Math.round(crop.y * image.analysis.height),
    w: Math.round(crop.w * image.analysis.width),
    h: Math.round(crop.h * image.analysis.height),
  };

  const isGif = image.analysis.format === 'GIF';

  const handleApply = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const result = await renderEditedImage({
        originalBytes: image.originalBytes,
        sourceUrl: image.previewUrl,
        crop: { x: cropPixels.x, y: cropPixels.y, w: cropPixels.w, h: cropPixels.h },
        scale,
        quality,
        format,
        attachExif,
        rotateDeg,
        flipH,
        flipV,
        filters: filters.brightness === 1 && filters.contrast === 1 && filters.saturation === 1 ? null : filters,
        scrubOptions: options,
      });
      const url = URL.createObjectURL(result.blob);
      const ext = format === 'jpeg' ? 'jpg' : format;
      const base = image.fileName.replace(/\.[^.]+$/, '');
      setResult({
        url,
        blob: result.blob,
        width: result.width,
        height: result.height,
        size: result.bytes.length,
        exifReinserted: result.exifReinserted,
        filename: `${base}_edited.${ext}`,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Edit failed');
    } finally {
      setBusy(false);
    }
  }, [
    busy,
    image,
    cropPixels.x,
    cropPixels.y,
    cropPixels.w,
    cropPixels.h,
    scale,
    quality,
    format,
    attachExif,
    rotateDeg,
    flipH,
    flipV,
    filters,
    options,
  ]);

  const downloadResult = () => {
    if (!result) return;
    const a = document.createElement('a');
    a.href = result.url;
    a.download = result.filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const shareResult = async () => {
    if (!result) return;
    const file = new File([result.blob], result.filename, { type: result.blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: result.filename });
        return;
      } catch {
        // user cancelled — fall through
      }
    }
    downloadResult();
  };

  const resetEdits = () => {
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    setPreset('free');
    setCrop({ x: 0, y: 0, w: 1, h: 1 });
    setScale(1);
    setCustomWidth('');
    setRotateDeg(0);
    setFlipH(false);
    setFlipV(false);
    setFilters({ brightness: 1, contrast: 1, saturation: 1 });
    setError(null);
  };

  const sliderValue = Math.round(scale * 100);

  const strengthLabel = (v: number) => `${Math.round(v * 100)}%`;

  return (
    <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      {/* Header / trigger */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-4 py-3.5 text-left"
      >
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
            <Wrench className="h-4 w-4" />
          </div>
          <div>
            <p className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">Edit &amp; Export</p>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              Crop · Resize · Rotate · Enhance · Re-encode
            </p>
          </div>
        </div>
        <span
          className={`rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium ${
            open
              ? 'border-zinc-200 bg-zinc-50 text-zinc-500 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-400'
              : 'border-blue-200 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/50 dark:text-blue-300'
          }`}
        >
          {open ? 'Hide' : 'New'}
        </span>
      </button>

      {open && (
        <div className="space-y-4 border-t border-zinc-200 p-4 dark:border-zinc-800">
          {isGif ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
              <p className="font-semibold">GIF edits aren&apos;t available</p>
              <p className="mt-1 leading-relaxed">
                Crop/resize/re-encode would flatten the animation and destroy frames. Use the scrubber above to keep
                this GIF exactly as-is with AI metadata removed.
              </p>
            </div>
          ) : (
            <>
              {/* Crop canvas */}
              <div>
                <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Crop
                </p>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {ASPECT_PRESETS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => handlePreset(p.id)}
                      className={`rounded-lg border px-2 py-1 font-mono text-[11px] transition ${
                        preset === p.id
                          ? 'border-zinc-900 bg-zinc-950 text-white dark:border-zinc-100 dark:bg-zinc-50 dark:text-zinc-950'
                          : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="mt-3 flex justify-center">
                  <div
                    ref={containerRef}
                    className="relative overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-800"
                    style={{
                      aspectRatio: `${image.analysis.width || 4}/${image.analysis.height || 3}`,
                      maxWidth: '100%',
                      maxHeight: NATURAL_MAX_W * 1.15,
                      width: `min(100%, ${NATURAL_MAX_W * imgAspect}px)`,
                      touchAction: 'none',
                    }}
                    onPointerDown={(e) => e.currentTarget.focus()}
                  >
                    <img
                      src={image.previewUrl}
                      alt="Edit preview"
                      draggable={false}
                      className="pointer-events-none absolute left-0 top-0 h-full w-full select-none object-fill"
                      style={{
                        transform: `scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1})`,
                        filter:
                          filters.brightness !== 1 || filters.contrast !== 1 || filters.saturation !== 1
                            ? `brightness(${filters.brightness}) contrast(${filters.contrast}) saturate(${filters.saturation})`
                            : undefined,
                      }}
                    />
                    {/* Crop region */}
                    <div
                      className="absolute cursor-move"
                      style={{
                        left: `${crop.x * 100}%`,
                        top: `${crop.y * 100}%`,
                        width: `${crop.w * 100}%`,
                        height: `${crop.h * 100}%`,
                        boxShadow: '0 0 0 10000px rgba(9,9,11,0.6)',
                        outline: '2px solid rgba(59,130,246,0.95)',
                        outlineOffset: '-2px',
                        touchAction: 'none',
                      }}
                      onPointerDown={startDrag('move')}
                    >
                      {/* Move region only (crop box) — pointerdown is the drag handle */}
                      <span className="pointer-events-none absolute left-2 top-2 inline-flex items-center gap-1 rounded-md bg-zinc-950/80 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white">
                        <Crop className="h-2.5 w-2.5" />
                        {outDims.w}×{outDims.h}
                      </span>
                      {/* Resize handle */}
                      <button
                        type="button"
                        aria-label="Resize crop"
                        onPointerDown={startDrag('resize')}
                        className="absolute -bottom-2 -right-2 h-5 w-5 cursor-nwse-resize rounded-full border-2 border-white bg-blue-600 shadow-md"
                      />
                    </div>
                  </div>
                </div>
                <p className="mt-2 text-center font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                  Drag inside the frame to move · drag the blue handle to resize
                </p>
              </div>

              {/* Rotate / flip */}
              <div>
                <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Orientation
                </p>
                <div className="mt-2 flex gap-2">
                  <button
                    type="button"
                    onClick={() => setRotateDeg((d) => ((d + 90) % 360) as 0 | 90 | 180 | 270)}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2 py-2 text-xs font-medium text-zinc-700 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800"
                  >
                    <RotateCw className="h-3.5 w-3.5" /> Rotate 90°
                  </button>
                  <button
                    type="button"
                    onClick={() => setFlipH((v) => !v)}
                    className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-medium transition ${
                      flipH
                        ? 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                        : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <FlipHorizontal2 className="h-3.5 w-3.5" /> Flip H
                  </button>
                  <button
                    type="button"
                    onClick={() => setFlipV((v) => !v)}
                    className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-xs font-medium transition ${
                      flipV
                        ? 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300'
                        : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800'
                    }`}
                  >
                    <FlipVertical2 className="h-3.5 w-3.5" /> Flip V
                  </button>
                </div>
              </div>

              {/* Resize */}
              <div>
                <div className="flex items-center justify-between gap-2">
                  <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                    Resize
                  </p>
                  <span className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                    {outDims.w}×{outDims.h}px
                  </span>
                </div>
                <input
                  type="range"
                  min={10}
                  max={200}
                  step={5}
                  value={sliderValue}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    setScale(v / 100);
                    setCustomWidth('');
                  }}
                  className="mt-2 w-full accent-blue-600"
                  aria-label="Scale percentage"
                />
                <div className="mt-1.5 flex items-center gap-2">
                  <label className="flex flex-1 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 dark:border-zinc-700 dark:bg-zinc-900">
                    <Maximize2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                    <input
                      type="number"
                      min={1}
                      value={customWidth || (outDims.w || '')}
                      onChange={(e) => {
                        const w = Number(e.target.value);
                        setCustomWidth(e.target.value);
                        if (w > 0) {
                          const ratioW = crop.w * image.analysis.width || 1;
                          setScale(w / ratioW);
                        }
                      }}
                      className="w-full bg-transparent font-mono text-xs text-zinc-900 outline-none dark:text-zinc-100"
                      placeholder="Width px"
                      aria-label="Output width in pixels"
                    />
                    <span className="text-[10px] text-zinc-400">px</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setScale(1);
                      setCustomWidth('');
                    }}
                    className="rounded-lg border border-zinc-200 bg-white px-2.5 py-2 text-[11px] font-medium text-zinc-600 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                  >
                    100%
                  </button>
                </div>
              </div>

              {/* Enhance */}
              <div>
                <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                  Enhance
                </p>
                {(
                  [
                    ['brightness', 'Brightness', 1],
                    ['contrast', 'Contrast', 1],
                    ['saturation', 'Saturation', 1],
                  ] as const
                ).map(([key, label]) => (
                  <div key={key} className="mt-2.5 flex items-center gap-3">
                    <span className="w-24 shrink-0 text-[11px] text-zinc-600 dark:text-zinc-400">{label}</span>
                    <input
                      type="range"
                      min={key === 'saturation' ? 0 : 0.25}
                      max={2}
                      step={0.05}
                      value={filters[key as keyof EditFilters]}
                      onChange={(e) =>
                        setFilters((f) => ({ ...f, [key]: Number(e.target.value) }))
                      }
                      className="flex-1 accent-blue-600"
                      aria-label={`${label}`}
                    />
                    <span className="w-11 shrink-0 text-right font-mono text-[10px] tabular-nums text-zinc-500 dark:text-zinc-400">
                      {strengthLabel(filters[key as keyof EditFilters])}
                    </span>
                  </div>
                ))}
              </div>

              {/* Format + quality + EXIF */}
              <div className="space-y-3">
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={format}
                    onChange={(e) => setFormat(e.target.value as EditFormat)}
                    className="rounded-lg border border-zinc-200 bg-white px-2.5 py-2 font-mono text-xs text-zinc-800 outline-none focus:border-blue-400 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
                    aria-label="Output format"
                  >
                    <option value="jpeg">JPEG</option>
                    <option value="png">PNG (lossless)</option>
                    <option value="webp">WebP</option>
                  </select>
                  {(format === 'jpeg' || format === 'webp') && (
                    <label className="flex flex-1 items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-2 dark:border-zinc-700 dark:bg-zinc-900">
                      <span className="shrink-0 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">Quality</span>
                      <input
                        type="range"
                        min={10}
                        max={100}
                        value={Math.round(quality * 100)}
                        onChange={(e) => setQuality(Number(e.target.value) / 100)}
                        className="flex-1 accent-blue-600"
                        aria-label="Output quality"
                      />
                      <span className="shrink-0 font-mono text-[10px] text-zinc-600 dark:text-zinc-300">
                        {Math.round(quality * 100)}%
                      </span>
                    </label>
                  )}
                </div>

                <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-zinc-200 bg-white px-3 py-2.5 transition hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:bg-zinc-800">
                  <input
                    type="checkbox"
                    checked={attachExif}
                    onChange={() => setAttachExif((v) => !v)}
                    className="mt-0.5 h-4 w-4 rounded border-zinc-300 accent-blue-600 dark:border-zinc-600 dark:bg-zinc-900"
                  />
                  <span>
                    <span className="block text-xs font-medium text-zinc-800 dark:text-zinc-200">
                      Re-attach verified camera EXIF after re-encode
                    </span>
                    <span className="block text-[10px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                      Keeps Camera Body, Lens, Exposure, date and GPS — AI tags stay removed. JPEG / PNG only.
                    </span>
                  </span>
                </label>

                <p className="flex items-start gap-1.5 text-[10px] leading-relaxed text-zinc-400 dark:text-zinc-500">
                  <ImageIcon className="mt-0.5 h-3 w-3 shrink-0" />
                  Re-encoding rewrites pixels and rebuilds the container — AI tags are removed by construction.
                  Original ICC profiles and certain EXIF nuances may not survive.
                </p>
              </div>

              <button
                type="button"
                onClick={handleApply}
                disabled={busy}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-blue-600 px-4 py-3 text-sm font-semibold text-white shadow-sm transition hover:bg-blue-700 active:scale-[0.99] disabled:opacity-60"
              >
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                {busy ? 'Rendering…' : 'Apply Edit & Clean'}
              </button>

              {error && (
                <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
                  {error}
                </p>
              )}

              {result && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3.5 dark:border-emerald-900 dark:bg-emerald-950/30">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    <p className="text-xs font-semibold text-emerald-950 dark:text-emerald-200">
                      Edited &amp; cleaned — ready to export
                    </p>
                  </div>
                  <div className="mt-2.5 flex items-center gap-3">
                    <img
                      src={result.url}
                      alt="Edited output"
                      className="h-14 w-14 rounded-lg border border-emerald-200 object-cover dark:border-emerald-800"
                    />
                    <div className="flex-1 font-mono text-[11px] leading-relaxed text-emerald-900 dark:text-emerald-200">
                      <p>
                        {result.width}×{result.height} · {formatBytes(result.size)}
                      </p>
                      <p className="text-[10px] text-emerald-700 dark:text-emerald-300">
                        {result.exifReinserted ? 'Camera EXIF re-attached · AI tags absent' : 'Image re-encoded · AI tags absent'}
                      </p>
                    </div>
                  </div>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      onClick={downloadResult}
                      className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white transition hover:bg-emerald-700"
                    >
                      <Download className="h-3.5 w-3.5" /> Download {result.filename}
                    </button>
                    <button
                      type="button"
                      onClick={shareResult}
                      className="flex items-center justify-center rounded-lg border border-emerald-200 bg-white px-3 py-2 text-emerald-800 transition hover:bg-emerald-50 dark:border-emerald-900 dark:bg-zinc-900 dark:text-emerald-200 dark:hover:bg-zinc-800"
                      aria-label="Share edited image"
                    >
                      <Share2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={resetEdits}
                    className="mt-2 w-full rounded-lg py-1.5 text-[11px] font-medium text-zinc-500 transition hover:bg-white/70 hover:text-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
                  >
                    Reset edits
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
};
