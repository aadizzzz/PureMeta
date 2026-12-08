import React, { useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Cpu,
  Binary,
  ShieldCheck,
  Trash2,
  MapPin,
  Sliders,
  Copy,
  Check,
  FileText,
} from 'lucide-react';
import { ManagedImage, ScrubOptions } from '../types/metadata';
import { formatBytes } from '../utils/aiMetadataScrubber';
import { buildForensicReport } from '../utils/insights';

interface MetadataLedgerProps {
  image: ManagedImage;
  options: ScrubOptions;
}

export const MetadataLedger: React.FC<MetadataLedgerProps> = ({ image, options }) => {
  const [activeTab, setActiveTab] = useState<'forensic' | 'binary'>('forensic');
  const [segmentView, setSegmentView] = useState<'original' | 'cleaned'>('original');
  const [copiedReport, setCopiedReport] = useState(false);

  const isCleaned = image.scrubbed !== null;
  const originalFindings = image.analysis.aiFindings;
  const remainingFindingIds = new Set(
    (image.scrubbed?.verification.aiFindings ?? []).map((f) => `${f.segment}:${f.tag}`)
  );

  // Use post-scrub verified preserved fields when cleaned so GPS removal is accurately reflected
  const preservedFields = isCleaned
    ? image.scrubbed!.verification.preservedFields
    : image.analysis.preservedFields;

  const segmentsToRender =
    segmentView === 'cleaned' && isCleaned
      ? image.scrubbed!.verification.segments
      : image.analysis.segments;

  const handleCopyReport = async () => {
    try {
      await navigator.clipboard.writeText(buildForensicReport(image));
      setCopiedReport(true);
      setTimeout(() => setCopiedReport(false), 2000);
    } catch {
      // Clipboard unavailable in this context
    }
  };

  const handleDownloadReport = () => {
    const text = buildForensicReport(image);
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${image.fileName.replace(/\.[^.]+$/, '')}_puremeta_report.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const reportButtonClass =
    'flex h-7 w-7 items-center justify-center rounded-md border border-zinc-200 bg-white text-zinc-500 transition hover:bg-zinc-50 hover:text-zinc-800 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100';

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
      {/* Ledger Header + Tab Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/70 px-4 py-3 dark:border-zinc-800 dark:bg-zinc-800/40">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-zinc-700 dark:text-zinc-200">
            Metadata Forensic Ledger
          </span>
          <span className="rounded border border-zinc-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
            {image.analysis.format}
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopyReport}
            title="Copy forensic report to clipboard"
            className={reportButtonClass}
          >
            {copiedReport ? (
              <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
          </button>
          <button
            type="button"
            onClick={handleDownloadReport}
            title="Download forensic report (.txt)"
            className={reportButtonClass}
          >
            <FileText className="h-3.5 w-3.5" />
          </button>

          <div className="flex rounded-lg border border-zinc-200 bg-white p-0.5 text-xs dark:border-zinc-700 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => setActiveTab('forensic')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                activeTab === 'forensic'
                  ? 'bg-zinc-950 text-white dark:bg-zinc-50 dark:text-zinc-950'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              <Sliders className="h-3 w-3" />
              Forensic Split
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('binary')}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 font-medium transition ${
                activeTab === 'binary'
                  ? 'bg-zinc-950 text-white dark:bg-zinc-50 dark:text-zinc-950'
                  : 'text-zinc-600 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100'
              }`}
            >
              <Binary className="h-3 w-3" />
              Binary Segments ({image.analysis.segments.length})
            </button>
          </div>
        </div>
      </div>

      {activeTab === 'forensic' ? (
        <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {/* SECTION 1: AI METADATA (TARGETED / REMOVED) */}
          <div className="p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {originalFindings.length === 0 ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                ) : isCleaned && image.scrubbed!.verification.aiFindings.length === 0 ? (
                  <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <AlertTriangle className="h-4 w-4 text-red-600 dark:text-red-400" />
                )}
                <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  {originalFindings.length === 0
                    ? 'AI Content Triggers'
                    : isCleaned
                      ? 'AI Content Triggers — Surgical Scrub Result'
                      : 'AI Metadata Targeted for Removal'}
                </h3>
              </div>

              {originalFindings.length > 0 && (
                <span
                  className={`rounded-full px-2.5 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
                    isCleaned && image.scrubbed!.verification.aiFindings.length === 0
                      ? 'border border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300'
                      : 'border border-red-200 bg-red-50 text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300'
                  }`}
                >
                  {isCleaned
                    ? `${image.scrubbed!.removedCount} of ${originalFindings.length} Stripped`
                    : `${originalFindings.length} Detected`}
                </span>
              )}
            </div>

            {originalFindings.length === 0 ? (
              <div className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 dark:border-emerald-900 dark:bg-emerald-950/30">
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  <div>
                    <p className="text-xs font-semibold text-emerald-950 dark:text-emerald-200">
                      Zero AI metadata triggers found in this image
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-emerald-800/90 dark:text-emerald-300/90">
                      No C2PA Content Credentials, IPTC DigitalSourceType declarations, Generative Fill history, or
                      AI prompt chunks were detected. This photo already appears clean for Instagram and Threads.
                    </p>
                  </div>
                </div>
              </div>
            ) : (
              <div className="mt-3 space-y-2.5">
                {originalFindings.map((finding) => {
                  const enabledByOption = options[finding.optionKey];
                  const stillPresent = isCleaned && remainingFindingIds.has(`${finding.segment}:${finding.tag}`);
                  const wasRemoved = isCleaned && !stillPresent;

                  return (
                    <div
                      key={finding.id}
                      className={`rounded-xl border p-3.5 transition-all ${
                        wasRemoved
                          ? 'border-zinc-200 bg-zinc-50/70 dark:border-zinc-800 dark:bg-zinc-800/40'
                          : enabledByOption
                            ? 'border-red-200/90 bg-red-50/40 dark:border-red-900/60 dark:bg-red-950/30'
                            : 'border-zinc-200 bg-zinc-50/50 opacity-75 dark:border-zinc-800 dark:bg-zinc-800/40'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span
                            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                              wasRemoved
                                ? 'bg-zinc-200/70 text-zinc-500 dark:bg-zinc-700/60 dark:text-zinc-400'
                                : 'bg-red-100 text-red-800 dark:bg-red-900/50 dark:text-red-200'
                            }`}
                          >
                            {finding.segment}
                          </span>
                          <span
                            className={`font-mono text-xs font-semibold ${
                              wasRemoved
                                ? 'text-zinc-500 line-through dark:text-zinc-400'
                                : 'text-zinc-950 dark:text-zinc-50'
                            }`}
                          >
                            {finding.tag}
                          </span>
                        </div>

                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-[10px] text-zinc-400 tabular-nums dark:text-zinc-500">
                            {formatBytes(finding.byteImpact)}
                          </span>
                          {wasRemoved ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-emerald-700 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              Removed
                            </span>
                          ) : enabledByOption ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-red-200 bg-white px-2 py-0.5 font-mono text-[10px] font-semibold text-red-700 dark:border-red-900 dark:bg-zinc-900 dark:text-red-300">
                              <Trash2 className="h-2.5 w-2.5" />
                              Will Strip
                            </span>
                          ) : (
                            <span className="rounded-full border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[10px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
                              Skipped
                            </span>
                          )}
                        </div>
                      </div>

                      <p
                        className={`mt-2 break-all rounded-md bg-white/80 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed ring-1 ring-zinc-200/70 ${
                          wasRemoved
                            ? 'text-zinc-400 line-through dark:text-zinc-500'
                            : 'text-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-200 dark:ring-zinc-800'
                        }`}
                      >
                        {finding.value}
                      </p>

                      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <span>{finding.reason}</span>
                        <span className="shrink-0 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                          {finding.category}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* SECTION 2: AUTHENTIC CAMERA & PHOTO DATA (PRESERVED UNTOUCHED) */}
          <div className="p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Camera className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  Authentic Camera &amp; Photo Data — Preserved Untouched
                </h3>
              </div>
              <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-emerald-700 tabular-nums dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-300">
                {preservedFields.length} Kept
              </span>
            </div>

            <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
              Unlike generic scrubbers that destroy EXIF and wash out colors, PureMeta keeps your real camera
              identity, exposure settings, color profile, and pixel bitstream intact.
            </p>

            {preservedFields.length === 0 ? (
              <div className="mt-3 rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 text-xs text-zinc-500 dark:border-zinc-800 dark:bg-zinc-800/40 dark:text-zinc-400">
                No camera EXIF tags were present in the original file; image pixel data and structural headers are
                preserved bit-for-bit.
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                {preservedFields.map((field) => {
                  const willStripGps = field.isGps && options.stripGps && !isCleaned;
                  return (
                    <div
                      key={field.id}
                      className={`flex flex-col justify-between rounded-xl border p-3 ${
                        willStripGps
                          ? 'border-amber-200 bg-amber-50/50 dark:border-amber-900 dark:bg-amber-950/30'
                          : 'border-emerald-200/70 bg-emerald-50/25 dark:border-emerald-900/60 dark:bg-emerald-950/20'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                          {field.isGps ? (
                            <MapPin className="h-3 w-3 text-amber-600 dark:text-amber-400" />
                          ) : (
                            <Cpu className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                          )}
                          {field.tag}
                        </span>
                        <span
                          className={`rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider ${
                            willStripGps
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-900/50 dark:text-amber-300'
                              : 'bg-emerald-100/80 text-emerald-800 dark:bg-emerald-900/50 dark:text-emerald-300'
                          }`}
                        >
                          {willStripGps ? 'Will Strip' : 'Preserved'}
                        </span>
                      </div>
                      <p className="mt-1.5 font-mono text-xs font-medium text-zinc-900 dark:text-zinc-100">
                        {field.value}
                      </p>
                      <span className="mt-1 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                        {field.segment}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      ) : (
        /* BINARY SEGMENTS MAP TAB */
        <div className="p-4 sm:p-5">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              Exact byte-level container structure parsed directly from the file buffer.
            </p>
            {isCleaned && (
              <div className="flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-800/60">
                <button
                  type="button"
                  onClick={() => setSegmentView('original')}
                  className={`rounded px-2 py-0.5 font-medium ${
                    segmentView === 'original'
                      ? 'bg-white text-zinc-900 shadow-2xs dark:bg-zinc-900 dark:text-zinc-50'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  Original ({image.analysis.segments.length})
                </button>
                <button
                  type="button"
                  onClick={() => setSegmentView('cleaned')}
                  className={`rounded px-2 py-0.5 font-medium ${
                    segmentView === 'cleaned'
                      ? 'bg-emerald-600 text-white shadow-2xs'
                      : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  Cleaned Output ({image.scrubbed!.verification.segments.length})
                </button>
              </div>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-zinc-200 bg-zinc-50 font-mono text-[10px] uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-800/60 dark:text-zinc-400">
                <tr>
                  <th className="px-3 py-2">Marker</th>
                  <th className="px-3 py-2">Segment / Chunk</th>
                  <th className="px-3 py-2 text-right">Offset</th>
                  <th className="px-3 py-2 text-right">Size</th>
                  <th className="px-3 py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-100 font-mono text-[11px] dark:divide-zinc-800">
                {segmentsToRender.map((seg) => (
                  <tr key={seg.id} className="hover:bg-zinc-50/70 dark:hover:bg-zinc-800/40">
                    <td className="whitespace-nowrap px-3 py-2 font-semibold text-zinc-700 dark:text-zinc-300">
                      {seg.marker}
                    </td>
                    <td className="px-3 py-2">
                      <div className="font-sans text-xs font-medium text-zinc-900 dark:text-zinc-100">{seg.name}</div>
                      <div className="font-sans text-[11px] text-zinc-500 dark:text-zinc-400">{seg.note}</div>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-zinc-500 tabular-nums dark:text-zinc-400">
                      0x{seg.offset.toString(16).toUpperCase().padStart(5, '0')}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right text-zinc-700 tabular-nums dark:text-zinc-300">
                      {formatBytes(seg.length)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right">
                      {seg.action === 'STRIP' ? (
                        <span className="rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-900/50 dark:text-red-300">
                          STRIP
                        </span>
                      ) : seg.action === 'SURGICAL_EDIT' ? (
                        <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 dark:bg-blue-900/50 dark:text-blue-300">
                          SURGICAL
                        </span>
                      ) : (
                        <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300">
                          KEEP
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
