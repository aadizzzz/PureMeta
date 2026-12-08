import React from 'react';
import { ScanSearch, Camera, Film } from 'lucide-react';

export const InfoStrip: React.FC = () => {
  return (
    <section className="mt-14 border-t border-zinc-200 pt-10 dark:border-zinc-800">
      <div className="mb-6">
        <p className="font-mono text-[11px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
          How Surgical Scrubbing Works
        </p>
        <h2 className="mt-1 text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          Precision metadata hygiene: not blind deletion
        </h2>
        <p className="mt-1 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
          JPEG · PNG · WebP · GIF · 100% Free Forever
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg border border-red-200 bg-red-50 text-red-600 dark:border-red-900 dark:bg-red-950/40 dark:text-red-400">
            <ScanSearch className="h-4 w-4" />
          </div>
          <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
            What triggers Instagram&apos;s AI warning
          </h3>
          <ul className="mt-2.5 list-disc space-y-2 pl-4 text-xs leading-relaxed text-zinc-600 marker:text-zinc-400 dark:text-zinc-400 dark:marker:text-zinc-500">
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Everyday AI edits get flagged:</strong>{' '}
              Photoshop Generative Fill, Pixel Magic Editor, Galaxy AI, and Topaz AI embed{' '}
              <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                C2PA
              </code>{' '}
              (<code className="font-mono text-[11px]">APP11</code>/<code className="font-mono text-[11px]">caBX</code>
              ) and{' '}
              <code className="rounded bg-zinc-100 px-1 py-0.5 font-mono text-[11px] text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                DigitalSourceType
              </code>{' '}
              tags.
            </li>
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Automatic platform labels:</strong>{' '}
              Those tags trigger Meta&apos;s &ldquo;AI Info&rdquo; badge even when you only cleaned up a background or
              sharpened a shot.
            </li>
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Surgical cleanup &amp; check:</strong>{' '}
              PureMeta strips those exact signals and shows a per-platform readiness check before you post.
            </li>
          </ul>
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-600 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-400">
            <Camera className="h-4 w-4" />
          </div>
          <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">Why keep authentic Camera EXIF?</h3>
          <ul className="mt-2.5 list-disc space-y-2 pl-4 text-xs leading-relaxed text-zinc-600 marker:text-zinc-400 dark:text-zinc-400 dark:marker:text-zinc-500">
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Avoid quality &amp; color loss:</strong>{' '}
              Standard scrubbers re-compress photos (losing sharpness) and wipe ICC color profiles (washing out skin
              tones) along with camera EXIF.
            </li>
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">In-place binary editing:</strong>{' '}
              PureMeta deletes <strong className="font-semibold text-zinc-900 dark:text-zinc-200">only</strong> AI
              declarations while keeping your camera body, lens, exposure, decoded GPS, and pixels untouched.
            </li>
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Instant workflow &amp; export:</strong>{' '}
              Use <strong className="font-semibold text-zinc-900 dark:text-zinc-200">auto-strip</strong> for one-step
              cleaning, or <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Edit &amp; Export</strong>{' '}
              to crop, rotate, resize, enhance, and re-attach verified camera EXIF on JPEG/PNG output.
            </li>
          </ul>
        </div>

        <div className="rounded-2xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg border border-zinc-200 bg-zinc-100 text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
            <Film className="h-4 w-4" />
          </div>
          <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">Still photos only (no video)</h3>
          <ul className="mt-2.5 list-disc space-y-2 pl-4 text-xs leading-relaxed text-zinc-600 marker:text-zinc-400 dark:text-zinc-400 dark:marker:text-zinc-500">
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Why video is excluded:</strong> Video AI
              labeling is subjective and relies on platform-side frame heuristics and re-muxing pipelines.
            </li>
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Lossless photo focus:</strong> Staying
              laser-focused on <code className="font-mono text-[11px]">JPEG</code>,{' '}
              <code className="font-mono text-[11px]">PNG</code>, <code className="font-mono text-[11px]">WebP</code>,
              and <code className="font-mono text-[11px]">GIF</code> guarantees instant, zero-upload results.
            </li>
            <li>
              <strong className="font-semibold text-zinc-900 dark:text-zinc-200">Power-user exports:</strong> Includes
              copy-to-clipboard and forensic report export for every image.
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
};
