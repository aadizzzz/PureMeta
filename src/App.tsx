import { useCallback, useEffect, useState } from 'react';
import { Analytics } from '@vercel/analytics/react';
import { SpeedInsights } from '@vercel/speed-insights/react';
import { Header } from './components/Header';
import { DropZone } from './components/DropZone';
import { Workspace } from './components/Workspace';
import { InfoStrip } from './components/InfoStrip';
import { InstallAppModal } from './components/InstallAppModal';
import { ManagedImage, ScrubOptions } from './types/metadata';
import {
  analyzeImageBytes,
  DEFAULT_SCRUB_OPTIONS,
  detectImageFormat,
  formatBytes,
  scrubAiMetadata,
} from './utils/aiMetadataScrubber';
import { generateSampleFile, SAMPLE_PRESETS, SamplePreset } from './utils/sampleImageBuilder';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

type Theme = 'light' | 'dark';

const THEME_STORAGE_KEY = 'puremeta-theme';
const OPTIONS_STORAGE_KEY = 'puremeta-options';
const AUTOCLEAN_STORAGE_KEY = 'puremeta-autoclean';

function getInitialTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === 'dark' || stored === 'light') return stored;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function loadStoredOptions(): ScrubOptions {
  try {
    const raw = localStorage.getItem(OPTIONS_STORAGE_KEY);
    if (!raw) return DEFAULT_SCRUB_OPTIONS;
    return { ...DEFAULT_SCRUB_OPTIONS, ...(JSON.parse(raw) as Partial<ScrubOptions>) };
  } catch {
    return DEFAULT_SCRUB_OPTIONS;
  }
}

function loadStoredAutoClean(): boolean {
  try {
    return localStorage.getItem(AUTOCLEAN_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

async function getImageDimensions(url: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
    img.onerror = () => resolve({ width: 0, height: 0 });
    img.src = url;
  });
}

function isVideoFile(file: File): boolean {
  if (file.type.startsWith('video/')) return true;
  return /\.(mp4|mov|m4v|webm|mkv|avi|3gp)$/i.test(file.name);
}

function isHeicFile(file: File): boolean {
  return (
    /\.(heic|heif)$/i.test(file.name) || file.type === 'image/heic' || file.type === 'image/heif'
  );
}

export function App() {
  const [theme, setTheme] = useState<Theme>(getInitialTheme);
  const [images, setImages] = useState<ManagedImage[]>([]);
  const [selectedId, setSelectedId] = useState<string>('');
  const [options, setOptions] = useState<ScrubOptions>(loadStoredOptions);
  const [autoClean, setAutoClean] = useState<boolean>(loadStoredAutoClean);
  const [rejectedMessage, setRejectedMessage] = useState<string | null>(null);
  const [installModalOpen, setInstallModalOpen] = useState(false);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );

  // Apply theme class + persist preference
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle('dark', theme === 'dark');
    root.style.colorScheme = theme;
    try {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
    } catch {
      // storage unavailable — theme still applies for this session
    }
  }, [theme]);

  // Follow OS theme changes until the user makes an explicit choice
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => {
      try {
        if (!localStorage.getItem(THEME_STORAGE_KEY)) {
          setTheme(e.matches ? 'dark' : 'light');
        }
      } catch {
        setTheme(e.matches ? 'dark' : 'light');
      }
    };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  // Persist scrub settings + auto-clean preference
  useEffect(() => {
    try {
      localStorage.setItem(OPTIONS_STORAGE_KEY, JSON.stringify(options));
    } catch {
      // ignore
    }
  }, [options]);

  useEffect(() => {
    try {
      localStorage.setItem(AUTOCLEAN_STORAGE_KEY, autoClean ? '1' : '0');
    } catch {
      // ignore
    }
  }, [autoClean]);

  // Track online / offline status
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  const handleToggleTheme = useCallback(() => {
    setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  }, []);

  // Listen for PWA install prompt
  useEffect(() => {
    if (window.matchMedia('(display-mode: standalone)').matches) {
      setIsInstalled(true);
    }

    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };
    const handleInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);
    window.addEventListener('appinstalled', handleInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
      window.removeEventListener('appinstalled', handleInstalled);
    };
  }, []);

  const ingestFiles = useCallback(
    async (
      incomingFiles: File[],
      sampleMeta?: { isSample: boolean; sampleLabel: string }
    ) => {
      const videoFiles = incomingFiles.filter(isVideoFile);
      const heicFiles = incomingFiles.filter((f) => !isVideoFile(f) && isHeicFile(f));
      const supportedFiles = incomingFiles.filter((f) => !isVideoFile(f) && !isHeicFile(f));

      const unsupportedNames: string[] = [];
      const parsedItems: ManagedImage[] = [];

      for (const file of supportedFiles) {
        const buffer = await file.arrayBuffer();
        const bytes = new Uint8Array(buffer);
        const fmt = detectImageFormat(bytes);

        if (fmt === 'UNKNOWN') {
          unsupportedNames.push(file.name);
          continue;
        }

        const previewUrl = URL.createObjectURL(file);
        const { width, height } = await getImageDimensions(previewUrl);
        const analysis = analyzeImageBytes(bytes, width, height, options);

        parsedItems.push({
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
          fileName: file.name,
          originalFile: file,
          originalBytes: bytes,
          previewUrl,
          analysis,
          scrubbed: null,
          status: analysis.aiFindings.length === 0 ? 'already_clean' : 'analyzed',
          isSample: sampleMeta?.isSample,
          sampleLabel: sampleMeta?.sampleLabel,
        });
      }

      if (videoFiles.length > 0) {
        setRejectedMessage(
          `Skipped ${videoFiles.length} video file${videoFiles.length > 1 ? 's' : ''} (${videoFiles
            .map((v) => v.name)
            .slice(0, 2)
            .join(', ')}). PureMeta is strictly for images (JPEG, PNG, WebP, GIF) — video AI detection is subjective and varies by platform.`
        );
      } else if (heicFiles.length > 0) {
        setRejectedMessage(
          `Skipped ${heicFiles.length} HEIC/HEIF photo${heicFiles.length > 1 ? 's' : ''} (${heicFiles
            .map((h) => h.name)
            .slice(0, 2)
            .join(', ')}). HEIC support is on our roadmap — convert to JPEG or PNG first, then scrub.`
        );
      } else if (unsupportedNames.length > 0) {
        setRejectedMessage(
          `Unsupported format skipped (${unsupportedNames.slice(0, 2).join(', ')}). Please upload JPEG, PNG, WebP, or GIF images.`
        );
      } else {
        setRejectedMessage(null);
      }

      if (parsedItems.length > 0) {
        const finalItems = autoClean
          ? parsedItems.map((item) => ({
              ...item,
              scrubbed: scrubAiMetadata(
                item.originalBytes,
                item.analysis.width,
                item.analysis.height,
                options
              ),
              status: 'cleaned' as const,
            }))
          : parsedItems;
        setImages((prev) => [...prev, ...finalItems]);
        setSelectedId(finalItems[0].id);
      }
    },
    [options, autoClean]
  );

  // Global clipboard paste support (Ctrl+V / Cmd+V)
  useEffect(() => {
    const handlePaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files: File[] = [];
      for (const item of Array.from(items)) {
        if (item.kind === 'file') {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        void ingestFiles(files);
      }
    };
    window.addEventListener('paste', handlePaste);
    return () => window.removeEventListener('paste', handlePaste);
  }, [ingestFiles]);

  const handleLoadSample = useCallback(
    async (presetId: SamplePreset['id']) => {
      const preset = SAMPLE_PRESETS.find((p) => p.id === presetId);
      const file = await generateSampleFile(presetId);
      await ingestFiles([file], {
        isSample: true,
        sampleLabel: preset?.label ?? 'Sample',
      });
    },
    [ingestFiles]
  );

  const handleChangeOptions = useCallback((nextOptions: ScrubOptions) => {
    setOptions(nextOptions);
    // Re-evaluate segment actions with updated options
    setImages((prev) =>
      prev.map((img) => ({
        ...img,
        analysis: analyzeImageBytes(
          img.originalBytes,
          img.analysis.width,
          img.analysis.height,
          nextOptions
        ),
      }))
    );
  }, []);

  const handleScrubOne = useCallback(
    (id: string) => {
      setImages((prev) =>
        prev.map((img) => {
          if (img.id !== id) return img;
          if (img.scrubbed?.cleanedUrl) {
            URL.revokeObjectURL(img.scrubbed.cleanedUrl);
          }
          const scrubbed = scrubAiMetadata(
            img.originalBytes,
            img.analysis.width,
            img.analysis.height,
            options
          );
          return {
            ...img,
            scrubbed,
            status: 'cleaned',
          };
        })
      );
    },
    [options]
  );

  const handleScrubAll = useCallback(() => {
    setImages((prev) =>
      prev.map((img) => {
        if (img.scrubbed?.cleanedUrl) {
          URL.revokeObjectURL(img.scrubbed.cleanedUrl);
        }
        const scrubbed = scrubAiMetadata(
          img.originalBytes,
          img.analysis.width,
          img.analysis.height,
          options
        );
        return {
          ...img,
          scrubbed,
          status: 'cleaned',
        };
      })
    );
  }, [options]);

  const handleRemoveImage = useCallback(
    (id: string) => {
      setImages((prev) => {
        const target = prev.find((i) => i.id === id);
        if (target) {
          URL.revokeObjectURL(target.previewUrl);
          if (target.scrubbed?.cleanedUrl) {
            URL.revokeObjectURL(target.scrubbed.cleanedUrl);
          }
        }
        const remaining = prev.filter((i) => i.id !== id);
        if (selectedId === id) {
          setSelectedId(remaining[0]?.id ?? '');
        }
        return remaining;
      });
    },
    [selectedId]
  );

  const handleClearAll = useCallback(() => {
    images.forEach((img) => {
      URL.revokeObjectURL(img.previewUrl);
      if (img.scrubbed?.cleanedUrl) {
        URL.revokeObjectURL(img.scrubbed.cleanedUrl);
      }
    });
    setImages([]);
    setSelectedId('');
    setRejectedMessage(null);
  }, [images]);

  const handleTriggerNativeInstall = async () => {
    if (!deferredPrompt) return;
    await deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    if (choice.outcome === 'accepted') {
      setIsInstalled(true);
    }
    setDeferredPrompt(null);
  };

  const cleanedCount = images.filter((i) => i.scrubbed !== null).length;
  const removedBytes = images.reduce((sum, i) => sum + (i.scrubbed?.bytesRemoved ?? 0), 0);

  return (
    <div className="min-h-screen bg-[#FAFAFA] text-[#09090B] transition-colors duration-200 dark:bg-zinc-950 dark:text-zinc-50">
      <Header
        onOpenInstallModal={() => setInstallModalOpen(true)}
        hasNativeInstallPrompt={deferredPrompt !== null && !isInstalled}
        theme={theme}
        onToggleTheme={handleToggleTheme}
      />

      <main className="mx-auto max-w-6xl px-4 pb-20 pt-8 sm:px-6 sm:pt-12">
        {/* Compact Authoritative Hero */}
        <section className="mb-8 max-w-2xl">
          <h1 className="text-3xl font-bold tracking-tight text-zinc-950 dark:text-zinc-50 sm:text-4xl">
            Strip AI tags. Keep your camera.
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-zinc-600 dark:text-zinc-400 sm:text-base">
            Surgically deletes <span className="font-medium text-zinc-900 dark:text-zinc-100">C2PA</span>,{' '}
            <span className="font-medium text-zinc-900 dark:text-zinc-100">IPTC DigitalSourceType</span>, and
            generative edit metadata from your photos (JPEG, PNG, WebP, GIF)—so enhanced shots don&apos;t get
            unfairly flagged as &ldquo;AI Info&rdquo; on Instagram. Authentic camera EXIF and pixels stay 100%
            untouched.
          </p>
        </section>

        {/* Session Stats Strip */}
        {images.length > 0 && (
          <div className="mb-6 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[
              { label: 'Photos loaded', value: String(images.length) },
              { label: 'Cleaned', value: String(cleanedCount) },
              { label: 'AI metadata removed', value: formatBytes(removedBytes) },
              { label: 'Uploads', value: '0' },
            ].map((stat) => (
              <div
                key={stat.label}
                className="rounded-xl border border-zinc-200 bg-white px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-900"
              >
                <p className="font-mono text-lg font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                  {stat.value}
                </p>
                <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">{stat.label}</p>
              </div>
            ))}
          </div>
        )}

        {/* Primary Utility: Either DropZone (Empty State) or Precision Workspace */}
        {images.length === 0 ? (
          <DropZone
            onFilesSelected={(files) => void ingestFiles(files)}
            onLoadSample={handleLoadSample}
            rejectedMessage={rejectedMessage}
            onClearRejected={() => setRejectedMessage(null)}
          />
        ) : (
          <div className="space-y-4">
            {rejectedMessage && (
              <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                <span>{rejectedMessage}</span>
                <button
                  type="button"
                  onClick={() => setRejectedMessage(null)}
                  className="shrink-0 font-semibold underline"
                >
                  Dismiss
                </button>
              </div>
            )}

            <Workspace
              images={images}
              selectedId={selectedId}
              options={options}
              autoClean={autoClean}
              onSelectImage={setSelectedId}
              onAddFiles={(files) => void ingestFiles(files)}
              onRemoveImage={handleRemoveImage}
              onClearAll={handleClearAll}
              onChangeOptions={handleChangeOptions}
              onToggleAutoClean={() => setAutoClean((v) => !v)}
              onScrubOne={handleScrubOne}
              onScrubAll={handleScrubAll}
            />
          </div>
        )}

        {/* Concise Technical Explainer */}
        <InfoStrip />
      </main>

      <footer className="border-t border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-2 px-4 py-5 text-xs text-zinc-500 dark:text-zinc-400 sm:flex-row sm:px-6">
          <p>
            <strong className="font-semibold text-zinc-800 dark:text-zinc-100">PureMeta</strong> — Free, client-side
            surgical AI metadata scrubber for still photography.
          </p>
          <p
            className={`font-mono text-[11px] ${
              isOnline
                ? 'text-zinc-400 dark:text-zinc-500'
                : 'font-semibold text-amber-600 dark:text-amber-400'
            }`}
          >
            {isOnline
              ? 'Zero uploads · Zero quality loss · Images only'
              : 'Offline — PureMeta works fully offline'}
          </p>
        </div>
      </footer>

      <InstallAppModal
        isOpen={installModalOpen}
        onClose={() => setInstallModalOpen(false)}
        canPromptInstall={deferredPrompt !== null}
        onTriggerInstall={handleTriggerNativeInstall}
        isInstalled={isInstalled}
      />
      <Analytics />
      <SpeedInsights />
    </div>
  );
}

export default App;
