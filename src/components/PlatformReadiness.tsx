import { ComponentType } from 'react';
import { Camera, AtSign, ThumbsUp, Music2, MessageCircle, ArrowRight } from 'lucide-react';
import { ImageAnalysisResult } from '../types/metadata';
import { getPlatformReadiness, PlatformRisk } from '../utils/insights';

interface PlatformReadinessProps {
  analysis: ImageAnalysisResult;
  originalAnalysis: ImageAnalysisResult;
  isCleaned: boolean;
}

const PLATFORM_ICONS: Record<string, ComponentType<{ className?: string }>> = {
  instagram: Camera,
  threads: AtSign,
  facebook: ThumbsUp,
  tiktok: Music2,
  x: MessageCircle,
};

const RISK_STYLES: Record<PlatformRisk, string> = {
  HIGH: 'bg-red-100 text-red-700 dark:bg-red-900/50 dark:text-red-300',
  MEDIUM: 'bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300',
  LOW: 'bg-zinc-200/70 text-zinc-600 dark:bg-zinc-700/60 dark:text-zinc-300',
  CLEAN: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/50 dark:text-emerald-300',
};

const RISK_ORDER: Record<PlatformRisk, number> = { CLEAN: 0, LOW: 1, MEDIUM: 2, HIGH: 3 };

export const PlatformReadiness: React.FC<PlatformReadinessProps> = ({
  analysis,
  originalAnalysis,
  isCleaned,
}) => {
  const current = getPlatformReadiness(analysis);
  const original = getPlatformReadiness(originalAnalysis);

  return (
    <div className="rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-900">
      <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
        Platform Readiness
      </p>
      <div className="mt-2.5 space-y-1.5">
        {current.map((platform, idx) => {
          const Icon = PLATFORM_ICONS[platform.id] ?? MessageCircle;
          const before = original[idx];
          const improved = isCleaned && RISK_ORDER[before.risk] > RISK_ORDER[platform.risk];
          return (
            <div
              key={platform.id}
              className="flex items-center justify-between gap-2 rounded-lg bg-zinc-50/70 px-2.5 py-2 dark:bg-zinc-800/50"
            >
              <div className="flex min-w-0 items-center gap-2">
                <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-zinc-900 dark:text-zinc-100">
                    {platform.name}
                  </p>
                  <p className="truncate text-[10px] text-zinc-500 dark:text-zinc-400">{platform.tagline}</p>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                {improved && (
                  <span className="flex items-center gap-0.5 font-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                    <span className="line-through">{before.risk}</span>
                    <ArrowRight className="h-3 w-3" />
                  </span>
                )}
                <span
                  className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${RISK_STYLES[platform.risk]}`}
                >
                  {platform.risk}
                </span>
              </div>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-[10px] leading-relaxed text-zinc-400 dark:text-zinc-500">
        Based on metadata signals only — platform visual detection may still apply.
      </p>
    </div>
  );
};
