import { ImageAnalysisResult, ManagedImage } from '../types/metadata';
import { formatBytes } from './aiMetadataScrubber';

export type PlatformRisk = 'HIGH' | 'MEDIUM' | 'LOW' | 'CLEAN';

export interface PlatformReadiness {
  id: string;
  name: string;
  tagline: string;
  risk: PlatformRisk;
  note: string;
}

export function getPlatformReadiness(analysis: ImageAnalysisResult): PlatformReadiness[] {
  const findings = analysis.aiFindings;
  const hasC2pa = findings.some((f) => f.category === 'C2PA / Content Credentials');
  const hasDst = findings.some((f) => f.category === 'IPTC DigitalSourceType');
  const hasAiXmp = findings.some(
    (f) => f.category === 'XMP AI / Generative Tag' || f.category === 'IPTC AI Credit / Caption'
  );
  const hasAiSoftware = findings.some(
    (f) => f.category === 'AI Software Signature' || f.category === 'AI Prompt / Workflow'
  );
  const anyAi = findings.length > 0;

  const metaRisk = (high: boolean, medium: boolean): PlatformRisk =>
    high ? 'HIGH' : medium ? 'MEDIUM' : 'CLEAN';

  const metaNote = (risk: PlatformRisk): string =>
    risk === 'HIGH'
      ? 'AI metadata will likely trigger the platform AI label.'
      : risk === 'MEDIUM'
        ? 'AI signals present — a label is possible.'
        : 'No AI metadata signals — safe to post.';

  const meta = metaRisk(hasC2pa || hasDst, hasAiXmp || hasAiSoftware);
  const tiktok = metaRisk(hasC2pa, hasDst || hasAiXmp || hasAiSoftware);

  return [
    {
      id: 'instagram',
      name: 'Instagram',
      tagline: 'Meta "AI Info" label',
      risk: meta,
      note: metaNote(meta),
    },
    {
      id: 'threads',
      name: 'Threads',
      tagline: 'Meta "AI Info" label',
      risk: meta,
      note: metaNote(meta),
    },
    {
      id: 'facebook',
      name: 'Facebook',
      tagline: 'Meta "AI Info" label',
      risk: meta,
      note: metaNote(meta),
    },
    {
      id: 'tiktok',
      name: 'TikTok',
      tagline: 'AI-generated label',
      risk: tiktok,
      note: metaNote(tiktok),
    },
    {
      id: 'x',
      name: 'X (Twitter)',
      tagline: 'No metadata-based label',
      risk: anyAi ? 'LOW' : 'CLEAN',
      note: anyAi
        ? 'X does not auto-label from metadata; visual detection may still apply.'
        : 'No AI metadata signals — safe to post.',
    },
  ];
}

export function buildForensicReport(image: ManagedImage): string {
  const analysis = image.analysis;
  const cleaned = image.scrubbed;
  const lines: string[] = [];
  const rule = '------------------------------------------------------------';

  lines.push('PureMeta — Forensic Metadata Report');
  lines.push(rule);
  lines.push(`File:        ${image.fileName}`);
  lines.push(`Format:      ${analysis.format} (${analysis.mimeType})`);
  lines.push(`Dimensions:  ${analysis.width} x ${analysis.height}`);
  lines.push(`File size:   ${formatBytes(analysis.originalSize)}`);
  lines.push(`Generated:   ${new Date().toLocaleString()}`);
  lines.push('');

  if (cleaned) {
    lines.push('CLEANED OUTPUT');
    lines.push(`New size:    ${formatBytes(cleaned.cleanedSize)} (-${formatBytes(cleaned.bytesRemoved)})`);
    lines.push(`AI tags removed: ${cleaned.removedCount}`);
    lines.push(
      `Verification: re-parsed cleaned bytes — ${cleaned.verification.aiFindings.length} AI triggers remain`
    );
    lines.push('');
  }

  lines.push(`AI METADATA DETECTED (${analysis.aiFindings.length})`);
  lines.push(rule);
  if (analysis.aiFindings.length === 0) {
    lines.push('None — no AI metadata triggers found.');
  } else {
    for (const f of analysis.aiFindings) {
      const status = cleaned
        ? cleaned.verification.aiFindings.some((v) => v.segment === f.segment && v.tag === f.tag)
          ? 'STILL PRESENT'
          : 'REMOVED'
        : 'PENDING';
      lines.push(`[${status}] ${f.segment} · ${f.tag}`);
      lines.push(`  Value: ${f.value}`);
      lines.push(`  Why:   ${f.reason}`);
      lines.push(`  Size:  ${formatBytes(f.byteImpact)} · Category: ${f.category}`);
      lines.push('');
    }
  }

  lines.push(`AUTHENTIC DATA PRESERVED (${analysis.preservedFields.length})`);
  lines.push(rule);
  if (analysis.preservedFields.length === 0) {
    lines.push('No camera EXIF fields present in the original file.');
  } else {
    for (const p of analysis.preservedFields) {
      lines.push(`- ${p.tag}: ${p.value} (${p.segment})`);
    }
  }
  lines.push('');

  lines.push('PLATFORM READINESS (based on metadata signals)');
  lines.push(rule);
  const current = cleaned ? cleaned.verification : analysis;
  for (const platform of getPlatformReadiness(current)) {
    lines.push(`- ${platform.name}: ${platform.risk} — ${platform.note}`);
  }
  lines.push('');
  lines.push('Generated locally by PureMeta. 0 uploads. 0 pixels altered.');
  return lines.join('\n');
}
