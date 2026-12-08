import {
  AiFinding,
  BinarySegmentInfo,
  ImageAnalysisResult,
  ImageFormat,
  PreservedField,
  RiskLevel,
  ScrubbedResult,
  ScrubOptions,
} from '../types/metadata';

export const DEFAULT_SCRUB_OPTIONS: ScrubOptions = {
  stripC2pa: true,
  stripIptcXmpAi: true,
  stripAiSoftwareAndPrompts: true,
  stripGps: false,
};

const textDecoder = new TextDecoder('utf-8', { fatal: false });
const textEncoder = new TextEncoder();

// --- CRC32 for PNG Chunk Rebuilding ---
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let out = '';
  const limit = Math.min(end, bytes.length);
  for (let i = start; i < limit; i++) {
    const b = bytes[i];
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

function concatUint8Arrays(arrays: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function truncateValue(val: string, max = 160): string {
  const clean = val.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1) + '…';
}

// --- AI Signature Detection ---
const AI_SOFTWARE_PATTERNS: RegExp[] = [
  /adobe\s*firefly/i,
  /generative\s*(fill|expand|ai|recolor)/i,
  /midjourney/i,
  /dall[·\- ]?e/i,
  /openai/i,
  /stable\s*diffusion/i,
  /comfyui/i,
  /automatic1111/i,
  /invokeai/i,
  /novelai/i,
  /galaxy\s*ai/i,
  /magic\s*editor/i,
  /made\s*with\s*google\s*ai/i,
  /google\s*ai/i,
  /imagen\s*\d?/i,
  /topaz\s*photo\s*ai/i,
  /topaz\s*gigapixel\s*ai/i,
  /remini/i,
  /luminar\s*(ai|neo)/i,
  /magnific\s*ai/i,
  /recraft/i,
  /ideogram/i,
  /leonardo\.?ai/i,
  /flux\.?\d/i,
  /trainedAlgorithmicMedia/i,
  /compositeWithTrainedAlgorithmicMedia/i,
  /algorithmicMedia/i,
  /compositeSynthetic/i,
  /ai[\s\-_]generated/i,
  /ai[\s\-_]enhanced/i,
  /c2pa/i,
  /content\s*credentials/i,
  /steps:\s*\d+.*sampler:/i,
  /negative\s*prompt:/i,
  /cfg\s*scale:/i,
  /best\s*take/i,
  /reimagine/i,
  /apple\s*intelligence/i,
  /clean\s*up.*ai/i,
];

function matchesAiSignature(value: string): boolean {
  if (!value) return false;
  return AI_SOFTWARE_PATTERNS.some((rx) => rx.test(value));
}

const AI_PNG_KEYS = new Set([
  'parameters',
  'prompt',
  'workflow',
  'sd-metadata',
  'invokeai_metadata',
  'invokeai_graph',
  'dream',
  'nai_metadata',
  'generation_data',
  'ai_metadata',
  'c2pa',
]);

// --- Image Format Detection ---
export function detectImageFormat(bytes: Uint8Array): ImageFormat {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'JPEG';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'PNG';
  }
  if (
    bytes.length >= 12 &&
    bytesToAscii(bytes, 0, 4) === 'RIFF' &&
    bytesToAscii(bytes, 8, 12) === 'WEBP'
  ) {
    return 'WEBP';
  }
  return 'UNKNOWN';
}

// --- EXIF / TIFF Parser & In-Place Surgical Scrubber ---
interface ExifInspection {
  preserved: PreservedField[];
  aiFindings: AiFinding[];
  hasGps: boolean;
  cleanedExifPayload: Uint8Array;
  modified: boolean;
}

const ORIENTATION_LABELS: Record<number, string> = {
  1: 'Horizontal (Normal)',
  3: 'Rotated 180°',
  6: 'Rotated 90° CW',
  8: 'Rotated 90° CCW',
};

function parseAndScrubTiffExif(
  tiffBytes: Uint8Array,
  segmentLabel: string,
  options: ScrubOptions,
  applyScrub: boolean
): ExifInspection {
  const preserved: PreservedField[] = [];
  const aiFindings: AiFinding[] = [];
  let hasGps = false;
  let modified = false;
  const output = new Uint8Array(tiffBytes);

  if (tiffBytes.length < 8) {
    return { preserved, aiFindings, hasGps, cleanedExifPayload: output, modified };
  }

  const byteOrder = bytesToAscii(tiffBytes, 0, 2);
  const littleEndian = byteOrder === 'II';
  if (!littleEndian && byteOrder !== 'MM') {
    return { preserved, aiFindings, hasGps, cleanedExifPayload: output, modified };
  }

  const view = new DataView(tiffBytes.buffer, tiffBytes.byteOffset, tiffBytes.byteLength);
  const outView = new DataView(output.buffer, output.byteOffset, output.byteLength);

  const magic = view.getUint16(2, littleEndian);
  if (magic !== 42) {
    return { preserved, aiFindings, hasGps, cleanedExifPayload: output, modified };
  }

  const ifd0Offset = view.getUint32(4, littleEndian);

  const typeSize: Record<number, number> = {
    1: 1, // BYTE
    2: 1, // ASCII
    3: 2, // SHORT
    4: 4, // LONG
    5: 8, // RATIONAL
    7: 1, // UNDEFINED
    9: 4, // SLONG
    10: 8, // SRATIONAL
  };

  function getValueRange(entryOffset: number, type: number, count: number): { start: number; byteLen: number } | null {
    const unit = typeSize[type];
    if (!unit) return null;
    const byteLen = unit * count;
    if (byteLen <= 4) {
      return { start: entryOffset + 8, byteLen };
    }
    const ptr = view.getUint32(entryOffset + 8, littleEndian);
    if (ptr + byteLen > tiffBytes.length) return null;
    return { start: ptr, byteLen };
  }

  function readAscii(entryOffset: number, type: number, count: number): { text: string; start: number; byteLen: number } | null {
    const range = getValueRange(entryOffset, type, count);
    if (!range) return null;
    const slice = tiffBytes.subarray(range.start, range.start + range.byteLen);
    // Handle EXIF UserComment prefix ("ASCII\0\0\0" or "UNICODE\0")
    let text = '';
    if (type === 7 && slice.length > 8) {
      const prefix = bytesToAscii(slice, 0, 8);
      if (prefix.startsWith('ASCII')) {
        text = textDecoder.decode(slice.subarray(8)).replace(/\0+$/, '').trim();
      } else {
        text = textDecoder.decode(slice).replace(/\0+/g, ' ').trim();
      }
    } else {
      text = textDecoder.decode(slice).replace(/\0+$/, '').trim();
    }
    return { text, ...range };
  }

  function readRational(entryOffset: number, type: number, count: number): number | null {
    const range = getValueRange(entryOffset, type, count);
    if (!range || range.byteLen < 8) return null;
    const num = type === 10 ? view.getInt32(range.start, littleEndian) : view.getUint32(range.start, littleEndian);
    const den = type === 10 ? view.getInt32(range.start + 4, littleEndian) : view.getUint32(range.start + 4, littleEndian);
    if (den === 0) return null;
    return num / den;
  }

  function readShort(entryOffset: number, type: number, count: number): number | null {
    const range = getValueRange(entryOffset, type, count);
    if (!range || range.byteLen < 2) return null;
    return view.getUint16(range.start, littleEndian);
  }

  const WHITE_BALANCE: Record<number, string> = { 0: 'Auto', 1: 'Manual' };
  const METERING_MODES: Record<number, string> = {
    0: 'Unknown', 1: 'Average', 2: 'Center-Weighted', 3: 'Spot', 4: 'Multi-Spot', 5: 'Pattern', 6: 'Partial', 255: 'Other',
  };
  const EXPOSURE_PROGRAMS: Record<number, string> = {
    0: 'Not Defined', 1: 'Manual', 2: 'Normal Program', 3: 'Aperture Priority', 4: 'Shutter Priority',
    5: 'Creative Program', 6: 'Action Program', 7: 'Portrait Mode', 8: 'Landscape Mode',
  };
  const EXPOSURE_MODES: Record<number, string> = { 0: 'Auto Exposure', 1: 'Manual Exposure', 2: 'Auto Bracket' };
  const SCENE_TYPES: Record<number, string> = { 0: 'Standard', 1: 'Landscape', 2: 'Portrait', 3: 'Night Scene' };
  const LIGHT_SOURCES: Record<number, string> = {
    0: 'Unknown', 1: 'Daylight', 2: 'Fluorescent', 3: 'Tungsten (Incandescent)', 4: 'Flash',
    9: 'Fine Weather', 10: 'Cloudy Weather', 11: 'Shade', 12: 'Daylight Fluorescent (D 5700–7100K)',
    13: 'Day White Fluorescent (N 4600–5400K)', 14: 'Cool White Fluorescent (W 3900–4500K)',
    15: 'White Fluorescent (WW 3200–3700K)', 17: 'Standard Light A', 18: 'Standard Light B',
    19: 'Standard Light C', 20: 'D55', 21: 'D65', 22: 'D75', 23: 'D50', 24: 'ISO Studio Tungsten', 255: 'Other',
  };
  const RENDER_SETTINGS: Record<number, string> = { 0: 'Normal', 1: 'Low / Soft', 2: 'High / Hard' };

  const camera: {
    make: string;
    model: string;
    lensModel: string;
    exposureVal: number | null;
    fNumberVal: number | null;
    isoVal: number | null;
    focalVal: number | null;
    dateTaken: string;
    artist: string;
    copyright: string;
    orientation: string;
    colorSpace: string;
    exifIfdOffset: number | null;
    gpsEntryOffset: number | null;
    gpsIfdOffset: number | null;
    xResolution: number | null;
    resolutionUnit: string;
    imageDescription: string;
    processingSoftware: string;
    whiteBalance: string;
    flash: string;
    metering: string;
    exposureProgram: string;
    exposureMode: string;
    sceneType: string;
    lightSource: string;
    focal35: string;
    subjectDistance: string;
    contrast: string;
    saturation: string;
    sharpness: string;
    digitalZoom: string;
    gpsDecoded: string;
    gpsAltitude: string;
  } = {
    make: '',
    model: '',
    lensModel: '',
    exposureVal: null,
    fNumberVal: null,
    isoVal: null,
    focalVal: null,
    dateTaken: '',
    artist: '',
    copyright: '',
    orientation: '',
    colorSpace: '',
    exifIfdOffset: null,
    gpsEntryOffset: null,
    gpsIfdOffset: null,
    xResolution: null,
    resolutionUnit: '',
    imageDescription: '',
    processingSoftware: '',
    whiteBalance: '',
    flash: '',
    metering: '',
    exposureProgram: '',
    exposureMode: '',
    sceneType: '',
    lightSource: '',
    focal35: '',
    subjectDistance: '',
    contrast: '',
    saturation: '',
    sharpness: '',
    digitalZoom: '',
    gpsDecoded: '',
    gpsAltitude: '',
  };

  function scanIfd(offset: number, isExifSub: boolean) {
    if (offset < 8 || offset + 2 > tiffBytes.length) return;
    const numEntries = view.getUint16(offset, littleEndian);
    if (numEntries > 200) return;

    for (let i = 0; i < numEntries; i++) {
      const entryOffset = offset + 2 + i * 12;
      if (entryOffset + 12 > tiffBytes.length) break;

      const tag = view.getUint16(entryOffset, littleEndian);
      const type = view.getUint16(entryOffset + 2, littleEndian);
      const count = view.getUint32(entryOffset + 4, littleEndian);

      if (!isExifSub) {
        if (tag === 0x8769) {
          camera.exifIfdOffset = view.getUint32(entryOffset + 8, littleEndian);
        } else if (tag === 0x8825) {
          camera.gpsEntryOffset = entryOffset;
          camera.gpsIfdOffset = view.getUint32(entryOffset + 8, littleEndian);
          if (camera.gpsIfdOffset > 0 && camera.gpsIfdOffset < tiffBytes.length) {
            hasGps = true;
          }
        } else if (tag === 0x010f) {
          camera.make = readAscii(entryOffset, type, count)?.text ?? '';
        } else if (tag === 0x0110) {
          camera.model = readAscii(entryOffset, type, count)?.text ?? '';
        } else if (tag === 0x013b) {
          camera.artist = readAscii(entryOffset, type, count)?.text ?? '';
        } else if (tag === 0x8298) {
          camera.copyright = readAscii(entryOffset, type, count)?.text ?? '';
        } else if (tag === 0x0112) {
          const o = readShort(entryOffset, type, count);
          if (o) camera.orientation = ORIENTATION_LABELS[o] ?? `Orientation #${o}`;
        } else if (tag === 0x011a) {
          const r = readRational(entryOffset, type, count);
          if (r !== null) camera.xResolution = r;
        } else if (tag === 0x0128) {
          const u = readShort(entryOffset, type, count);
          if (u === 2) camera.resolutionUnit = 'DPI';
          else if (u === 3) camera.resolutionUnit = 'DPP (cm)';
        } else if (tag === 0x0132 && !camera.dateTaken) {
          camera.dateTaken = readAscii(entryOffset, type, count)?.text ?? '';
        } else if (tag === 0x0131 || tag === 0x000b || tag === 0x010e) {
          const info = readAscii(entryOffset, type, count);
          if (info && info.text) {
            const tagName =
              tag === 0x0131 ? 'EXIF:Software' : tag === 0x000b ? 'EXIF:ProcessingSoftware' : 'EXIF:ImageDescription';
            const hexTag = `0x${tag.toString(16).toUpperCase().padStart(4, '0')}`;
            if (matchesAiSignature(info.text)) {
              aiFindings.push({
                id: `exif-${hexTag}-${info.start}`,
                category: 'AI Software Signature',
                segment: `${segmentLabel} · ${hexTag}`,
                tag: tagName,
                value: truncateValue(info.text),
                reason: 'EXIF tag explicitly names an AI tool, generative fill, or prompt string.',
                byteImpact: info.byteLen,
                risk: 'MEDIUM',
                optionKey: 'stripAiSoftwareAndPrompts',
              });
              if (applyScrub && options.stripAiSoftwareAndPrompts) {
                output.fill(0, info.start, info.start + info.byteLen);
                modified = true;
              }
            } else if (tag === 0x0131) {
              preserved.push({
                id: `pres-software`,
                group: 'Attribution & Date',
                tag: 'Processing Software (Non-AI)',
                value: truncateValue(info.text, 80),
                segment: `${segmentLabel} · 0x0131`,
              });
            } else if (tag === 0x000b) {
              camera.processingSoftware = info.text;
            } else if (tag === 0x010e) {
              camera.imageDescription = info.text;
            }
          }
        }
      } else {
        // Exif SubIFD
        if (tag === 0x829a) {
          camera.exposureVal = readRational(entryOffset, type, count);
        } else if (tag === 0x829d) {
          camera.fNumberVal = readRational(entryOffset, type, count);
        } else if (tag === 0x8827) {
          camera.isoVal = readShort(entryOffset, type, count);
        } else if (tag === 0x920a) {
          camera.focalVal = readRational(entryOffset, type, count);
        } else if (tag === 0xa434) {
          camera.lensModel = readAscii(entryOffset, type, count)?.text ?? '';
        } else if (tag === 0x9003) {
          camera.dateTaken = readAscii(entryOffset, type, count)?.text ?? camera.dateTaken;
        } else if (tag === 0xa001) {
          const cs = readShort(entryOffset, type, count);
          if (cs === 1) camera.colorSpace = 'sRGB';
          else if (cs === 65535) camera.colorSpace = 'Uncalibrated (Display P3 / Wide Gamut)';
        } else if (tag === 0xa403) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.whiteBalance = WHITE_BALANCE[v] ?? `Mode #${v}`;
        } else if (tag === 0x9209) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.flash = (v & 1) === 1 ? 'Flash Fired' : 'No Flash';
        } else if (tag === 0x9207) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.metering = METERING_MODES[v] ?? `Mode #${v}`;
        } else if (tag === 0x8822) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.exposureProgram = EXPOSURE_PROGRAMS[v] ?? `Program #${v}`;
        } else if (tag === 0xa402) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.exposureMode = EXPOSURE_MODES[v] ?? `Mode #${v}`;
        } else if (tag === 0xa217) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.sceneType = SCENE_TYPES[v] ?? `Scene #${v}`;
        } else if (tag === 0x9208) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.lightSource = LIGHT_SOURCES[v] ?? `Source #${v}`;
        } else if (tag === 0xa405) {
          const v = readShort(entryOffset, type, count);
          if (v) camera.focal35 = `${v}mm`;
        } else if (tag === 0x9206) {
          const d = readRational(entryOffset, type, count);
          if (d !== null) camera.subjectDistance = d > 0 && d < 100000 ? `${d.toFixed(1)} m` : 'Infinity';
        } else if (tag === 0xa408) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.contrast = RENDER_SETTINGS[v] ?? `Setting #${v}`;
        } else if (tag === 0xa409) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.saturation = RENDER_SETTINGS[v] ?? `Setting #${v}`;
        } else if (tag === 0xa40a) {
          const v = readShort(entryOffset, type, count);
          if (v !== null) camera.sharpness = RENDER_SETTINGS[v] ?? `Setting #${v}`;
        } else if (tag === 0xa404) {
          const z = readRational(entryOffset, type, count);
          if (z !== null && z > 1) camera.digitalZoom = `${z.toFixed(1)}×`;
        } else if (tag === 0x9286) {
          const info = readAscii(entryOffset, type, count);
          if (info && info.text && matchesAiSignature(info.text)) {
            aiFindings.push({
              id: `exif-usercomment-${info.start}`,
              category: 'AI Prompt / Workflow',
              segment: `${segmentLabel} · 0x9286`,
              tag: 'EXIF:UserComment',
              value: truncateValue(info.text),
              reason: 'UserComment contains AI generation prompt or model parameters.',
              byteImpact: info.byteLen,
              risk: 'HIGH',
              optionKey: 'stripAiSoftwareAndPrompts',
            });
            if (applyScrub && options.stripAiSoftwareAndPrompts) {
              output.fill(0, info.start, info.start + info.byteLen);
              modified = true;
            }
          }
        }
      }
    }
  }

  scanIfd(ifd0Offset, false);
  if (camera.exifIfdOffset) {
    scanIfd(camera.exifIfdOffset, true);
  }
  if (camera.gpsIfdOffset) {
    scanGpsIfd(camera.gpsIfdOffset);
  }

  function readRationalArray(entryOffset: number, type: number, count: number): number[] {
    const range = getValueRange(entryOffset, type, count);
    if (!range) return [];
    const out: number[] = [];
    for (let i = 0; i < count; i++) {
      const start = range.start + i * 8;
      if (start + 8 > tiffBytes.length) break;
      const num = view.getUint32(start, littleEndian);
      const den = view.getUint32(start + 4, littleEndian);
      out.push(den === 0 ? 0 : num / den);
    }
    return out;
  }

  function scanGpsIfd(offset: number) {
    if (offset < 8 || offset + 2 > tiffBytes.length) return;
    const numEntries = view.getUint16(offset, littleEndian);
    if (numEntries > 100) return;
    let latRef = '';
    let lonRef = '';
    let lat: number[] = [];
    let lon: number[] = [];
    for (let i = 0; i < numEntries; i++) {
      const entryOffset = offset + 2 + i * 12;
      if (entryOffset + 12 > tiffBytes.length) break;
      const tag = view.getUint16(entryOffset, littleEndian);
      const type = view.getUint16(entryOffset + 2, littleEndian);
      const count = view.getUint32(entryOffset + 4, littleEndian);
      if (tag === 0x0001) {
        latRef = readAscii(entryOffset, type, count)?.text ?? '';
      } else if (tag === 0x0002) {
        lat = readRationalArray(entryOffset, type, count);
      } else if (tag === 0x0003) {
        lonRef = readAscii(entryOffset, type, count)?.text ?? '';
      } else if (tag === 0x0004) {
        lon = readRationalArray(entryOffset, type, count);
      } else if (tag === 0x0006) {
        const alt = readRational(entryOffset, type, count);
        if (alt !== null) camera.gpsAltitude = `${alt.toFixed(1)} m`;
      }
    }
    const toDecimal = (dms: number[], ref: string, positiveRef: string): number | null => {
      if (dms.length < 3) return null;
      const dec = dms[0] + dms[1] / 60 + dms[2] / 3600;
      return ref === positiveRef ? dec : -dec;
    };
    const latDec = toDecimal(lat, latRef, 'N');
    const lonDec = toDecimal(lon, lonRef, 'E');
    if (latDec !== null && lonDec !== null) {
      const fmt = (v: number, pos: string, neg: string) =>
        `${Math.abs(v).toFixed(5)}° ${v >= 0 ? pos : neg}`;
      camera.gpsDecoded = `${fmt(latDec, 'N', 'S')}, ${fmt(lonDec, 'E', 'W')}`;
    }
  }

  // Optional GPS scrubbing: zero the GPS IFD pointer in IFD0 safely without breaking offsets
  if (hasGps && applyScrub && options.stripGps && camera.gpsEntryOffset !== null) {
    if (camera.gpsIfdOffset && camera.gpsIfdOffset + 2 < output.length) {
      const gpsEntries = view.getUint16(camera.gpsIfdOffset, littleEndian);
      const gpsEnd = Math.min(output.length, camera.gpsIfdOffset + 2 + gpsEntries * 12 + 4);
      output.fill(0, camera.gpsIfdOffset, gpsEnd);
    }
    outView.setUint32(camera.gpsEntryOffset + 8, 0, littleEndian);
    outView.setUint16(camera.gpsEntryOffset, 0x0000, littleEndian);
    modified = true;
  }

  // Assemble clean preserved camera fields
  if (camera.make || camera.model) {
    const camName =
      camera.make && camera.model && camera.model.toLowerCase().startsWith(camera.make.toLowerCase())
        ? camera.model
        : [camera.make, camera.model].filter(Boolean).join(' ');
    preserved.push({
      id: 'pres-camera',
      group: 'Camera & Lens',
      tag: 'Camera Body',
      value: camName,
      segment: `${segmentLabel} · IFD0`,
    });
  }
  if (camera.lensModel) {
    preserved.push({
      id: 'pres-lens',
      group: 'Camera & Lens',
      tag: 'Lens Model',
      value: camera.lensModel,
      segment: `${segmentLabel} · 0xA434`,
    });
  }

  const exposureParts: string[] = [];
  if (camera.focalVal !== null) exposureParts.push(`${Math.round(camera.focalVal)}mm`);
  if (camera.fNumberVal !== null) exposureParts.push(`f/${Number(camera.fNumberVal.toFixed(1))}`);
  if (camera.exposureVal !== null && camera.exposureVal > 0) {
    if (camera.exposureVal < 1) {
      exposureParts.push(`1/${Math.round(1 / camera.exposureVal)}s`);
    } else {
      exposureParts.push(`${Number(camera.exposureVal.toFixed(2))}s`);
    }
  }
  if (camera.isoVal !== null) exposureParts.push(`ISO ${camera.isoVal}`);

  if (exposureParts.length > 0) {
    preserved.push({
      id: 'pres-exposure',
      group: 'Exposure',
      tag: 'Exposure Settings',
      value: exposureParts.join(' · '),
      segment: `${segmentLabel} · ExifIFD`,
    });
  }

  if (camera.dateTaken) {
    preserved.push({
      id: 'pres-date',
      group: 'Attribution & Date',
      tag: 'Date Taken',
      value: camera.dateTaken,
      segment: `${segmentLabel} · 0x9003`,
    });
  }
  if (camera.artist) {
    preserved.push({
      id: 'pres-artist',
      group: 'Attribution & Date',
      tag: 'Photographer / Artist',
      value: camera.artist,
      segment: `${segmentLabel} · 0x013B`,
    });
  }
  if (camera.copyright) {
    preserved.push({
      id: 'pres-copyright',
      group: 'Attribution & Date',
      tag: 'Copyright',
      value: camera.copyright,
      segment: `${segmentLabel} · 0x8298`,
    });
  }
  if (camera.colorSpace) {
    preserved.push({
      id: 'pres-colorspace',
      group: 'Color & Pixels',
      tag: 'EXIF Color Space',
      value: camera.colorSpace,
      segment: `${segmentLabel} · 0xA001`,
    });
  }
  if (camera.orientation) {
    preserved.push({
      id: 'pres-orientation',
      group: 'Color & Pixels',
      tag: 'Orientation',
      value: camera.orientation,
      segment: `${segmentLabel} · 0x0112`,
    });
  }
  const pushField = (
    id: string,
    group: PreservedField['group'],
    tag: string,
    value: string,
    segment: string
  ) => {
    if (value) {
      preserved.push({ id, group, tag, value, segment });
    }
  };

  pushField('pres-wb', 'Exposure', 'White Balance', camera.whiteBalance, `${segmentLabel} · 0xA403`);
  pushField('pres-flash', 'Exposure', 'Flash', camera.flash, `${segmentLabel} · 0x9209`);
  pushField('pres-metering', 'Exposure', 'Metering Mode', camera.metering, `${segmentLabel} · 0x9207`);
  pushField('pres-expprog', 'Exposure', 'Exposure Program', camera.exposureProgram, `${segmentLabel} · 0x8822`);
  pushField('pres-expmode', 'Exposure', 'Exposure Mode', camera.exposureMode, `${segmentLabel} · 0xA402`);
  pushField('pres-scene', 'Exposure', 'Scene Capture Type', camera.sceneType, `${segmentLabel} · 0xA217`);
  pushField('pres-light', 'Exposure', 'Light Source', camera.lightSource, `${segmentLabel} · 0x9208`);
  pushField('pres-subjdist', 'Exposure', 'Subject Distance', camera.subjectDistance, `${segmentLabel} · 0x9206`);
  pushField('pres-contrast', 'Exposure', 'Contrast', camera.contrast, `${segmentLabel} · 0xA408`);
  pushField('pres-saturation', 'Exposure', 'Saturation', camera.saturation, `${segmentLabel} · 0xA409`);
  pushField('pres-sharpness', 'Exposure', 'Sharpness', camera.sharpness, `${segmentLabel} · 0xA40A`);
  pushField('pres-focal35', 'Camera & Lens', '35mm Equivalent Focal', camera.focal35, `${segmentLabel} · 0xA405`);
  pushField('pres-dzoom', 'Camera & Lens', 'Digital Zoom', camera.digitalZoom, `${segmentLabel} · 0xA404`);
  pushField(
    'pres-res',
    'Color & Pixels',
    'Print Resolution',
    camera.xResolution !== null ? `${Math.round(camera.xResolution)} ${camera.resolutionUnit || 'DPI'}` : '',
    `${segmentLabel} · 0x011A`
  );
  pushField(
    'pres-desc',
    'Attribution & Date',
    'Image Description',
    truncateValue(camera.imageDescription, 120),
    `${segmentLabel} · 0x010E`
  );
  pushField(
    'pres-procsw',
    'Attribution & Date',
    'Processing Software',
    truncateValue(camera.processingSoftware, 80),
    `${segmentLabel} · 0x000B`
  );

  const gpsStripped = applyScrub && options.stripGps;
  if (camera.gpsDecoded && !gpsStripped) {
    preserved.push({
      id: 'pres-gps',
      group: 'Location',
      tag: 'GPS Coordinates',
      value: camera.gpsDecoded,
      segment: `${segmentLabel} · GPS IFD`,
      isGps: true,
    });
  } else if (hasGps && !camera.gpsDecoded && !gpsStripped) {
    preserved.push({
      id: 'pres-gps',
      group: 'Location',
      tag: 'GPS Coordinates',
      value: 'Present in EXIF GPS IFD (toggle GPS strip to remove)',
      segment: `${segmentLabel} · 0x8825`,
      isGps: true,
    });
  }
  if (camera.gpsAltitude && !gpsStripped) {
    preserved.push({
      id: 'pres-gps-alt',
      group: 'Location',
      tag: 'GPS Altitude',
      value: camera.gpsAltitude,
      segment: `${segmentLabel} · GPS IFD`,
    });
  }

  return { preserved, aiFindings, hasGps, cleanedExifPayload: output, modified };
}

// --- Surgical XMP Analyzer & Cleaner ---
interface XmpInspection {
  aiFindings: AiFinding[];
  preserved: PreservedField[];
  cleanedXml: string;
  modified: boolean;
  dropEntirePacket: boolean;
}

function inspectAndScrubXmp(
  xmlText: string,
  segmentLabel: string,
  options: ScrubOptions,
  applyScrub: boolean
): XmpInspection {
  const aiFindings: AiFinding[] = [];
  const preserved: PreservedField[] = [];
  let cleaned = xmlText;
  let modified = false;

  // 1. IPTC DigitalSourceType (Primary Meta/Instagram "AI Info" trigger!)
  const dstAttrRegex = /\s+(?:iptcExt|Iptc4xmpExt|plus):DigitalSourceType\s*=\s*"([^"]*)"/gi;
  let match: RegExpExecArray | null;
  while ((match = dstAttrRegex.exec(xmlText)) !== null) {
    const val = match[1];
    if (
      /trainedAlgorithmic|algorithmicMedia|compositeSynthetic|digitalArt|compositeWithTrainedAlgorithmic/i.test(val) ||
      matchesAiSignature(val)
    ) {
      aiFindings.push({
        id: `xmp-dst-attr-${match.index}`,
        category: 'IPTC DigitalSourceType',
        segment: segmentLabel,
        tag: 'iptcExt:DigitalSourceType',
        value: truncateValue(val),
        reason: 'Directly triggers Instagram & Meta "AI Info" content disclosure badge.',
        byteImpact: match[0].length,
        risk: 'HIGH',
        optionKey: 'stripIptcXmpAi',
      });
    }
  }
  if (applyScrub && options.stripIptcXmpAi) {
    const next = cleaned.replace(dstAttrRegex, (full, val) => {
      if (
        /trainedAlgorithmic|algorithmicMedia|compositeSynthetic|digitalArt|compositeWithTrainedAlgorithmic/i.test(val) ||
        matchesAiSignature(val)
      ) {
        modified = true;
        return '';
      }
      return full;
    });
    cleaned = next;
  }

  const dstElemRegex = /<(?:iptcExt|Iptc4xmpExt):DigitalSourceType[^>]*>([\s\S]*?)<\/(?:iptcExt|Iptc4xmpExt):DigitalSourceType>/gi;
  while ((match = dstElemRegex.exec(xmlText)) !== null) {
    const val = match[1].trim();
    if (
      /trainedAlgorithmic|algorithmicMedia|compositeSynthetic|digitalArt|compositeWithTrainedAlgorithmic/i.test(val) ||
      matchesAiSignature(val)
    ) {
      aiFindings.push({
        id: `xmp-dst-el-${match.index}`,
        category: 'IPTC DigitalSourceType',
        segment: segmentLabel,
        tag: 'iptcExt:DigitalSourceType',
        value: truncateValue(val),
        reason: 'Directly triggers Instagram & Meta "AI Info" content disclosure badge.',
        byteImpact: match[0].length,
        risk: 'HIGH',
        optionKey: 'stripIptcXmpAi',
      });
    }
  }
  if (applyScrub && options.stripIptcXmpAi) {
    cleaned = cleaned.replace(dstElemRegex, (full, val) => {
      if (
        /trainedAlgorithmic|algorithmicMedia|compositeSynthetic|digitalArt|compositeWithTrainedAlgorithmic/i.test(val) ||
        matchesAiSignature(val)
      ) {
        modified = true;
        return '';
      }
      return full;
    });
  }

  // 2. C2PA references embedded inside XMP
  const c2paAttrRegex = /\s+(?:c2pa|dcterms|xmpMM):[A-Za-z0-9_]*c2pa[A-Za-z0-9_]*\s*=\s*"([^"]*)"/gi;
  while ((match = c2paAttrRegex.exec(xmlText)) !== null) {
    aiFindings.push({
      id: `xmp-c2pa-attr-${match.index}`,
      category: 'C2PA / Content Credentials',
      segment: segmentLabel,
      tag: match[0].trim().split('=')[0],
      value: truncateValue(match[1]),
      reason: 'Embedded C2PA credential reference in XMP header.',
      byteImpact: match[0].length,
      risk: 'HIGH',
      optionKey: 'stripC2pa',
    });
  }
  if (applyScrub && options.stripC2pa) {
    cleaned = cleaned.replace(c2paAttrRegex, () => {
      modified = true;
      return '';
    });
  }

  const c2paElemRegex = /<c2pa:[^>]+>[\s\S]*?<\/c2pa:[^>]+>|<c2pa:[^>]+\/>/gi;
  while ((match = c2paElemRegex.exec(xmlText)) !== null) {
    aiFindings.push({
      id: `xmp-c2pa-el-${match.index}`,
      category: 'C2PA / Content Credentials',
      segment: segmentLabel,
      tag: 'c2pa:* (XMP Node)',
      value: truncateValue(match[0]),
      reason: 'C2PA manifest assertion stored inside XMP XML.',
      byteImpact: match[0].length,
      risk: 'HIGH',
      optionKey: 'stripC2pa',
    });
  }
  if (applyScrub && options.stripC2pa) {
    cleaned = cleaned.replace(c2paElemRegex, () => {
      modified = true;
      return '';
    });
  }

  // 3. AI CreatorTool, photoshop:Credit, photoshop:Source, GCamera AI attributes
  const aiAttrsRegex =
    /\s+(xmp:CreatorTool|photoshop:Credit|photoshop:Source|tiff:Software|GCamera:SpecialTypeID|GCreations:CameraBurstID)\s*=\s*"([^"]*)"/gi;
  while ((match = aiAttrsRegex.exec(xmlText)) !== null) {
    const tag = match[1];
    const val = match[2];
    if (matchesAiSignature(val) || (tag.toLowerCase() === 'gcamera:specialtypeid' && /magic|ai|reimagine|best/i.test(val))) {
      aiFindings.push({
        id: `xmp-attr-${tag}-${match.index}`,
        category: 'XMP AI / Generative Tag',
        segment: segmentLabel,
        tag,
        value: truncateValue(val),
        reason: 'Declares AI editing tool or AI credit (e.g., Google AI, Firefly, Generative Fill).',
        byteImpact: match[0].length,
        risk: 'HIGH',
        optionKey: 'stripIptcXmpAi',
      });
    }
  }
  if (applyScrub && options.stripIptcXmpAi) {
    cleaned = cleaned.replace(aiAttrsRegex, (full, tag, val) => {
      if (matchesAiSignature(val) || (tag.toLowerCase() === 'gcamera:specialtypeid' && /magic|ai|reimagine|best/i.test(val))) {
        modified = true;
        return '';
      }
      return full;
    });
  }

  // Element versions of photoshop:Credit / xmp:CreatorTool / dc:description (when AI-tainted)
  const aiElemsRegex = /<(xmp:CreatorTool|photoshop:Credit|photoshop:Source|dc:description)[^>]*>([\s\S]*?)<\/\1>/gi;
  while ((match = aiElemsRegex.exec(xmlText)) !== null) {
    const tag = match[1];
    const inner = match[2].replace(/<[^>]+>/g, ' ').trim();
    if (matchesAiSignature(inner)) {
      aiFindings.push({
        id: `xmp-el-${tag}-${match.index}`,
        category: 'XMP AI / Generative Tag',
        segment: segmentLabel,
        tag,
        value: truncateValue(inner),
        reason: 'XMP text field contains AI attribution or generation prompt.',
        byteImpact: match[0].length,
        risk: 'HIGH',
        optionKey: 'stripIptcXmpAi',
      });
    }
  }
  if (applyScrub && options.stripIptcXmpAi) {
    cleaned = cleaned.replace(aiElemsRegex, (full, _tag, inner) => {
      const plain = inner.replace(/<[^>]+>/g, ' ').trim();
      if (matchesAiSignature(plain)) {
        modified = true;
        return '';
      }
      return full;
    });
  }

  // 4. Photoshop / Lightroom xmpMM:History entries referencing Generative Fill / Firefly / AI
  const historyLiRegex = /<rdf:li\b[^>]*>[\s\S]*?<\/rdf:li>|<rdf:li\b[^>]*\/>/gi;
  while ((match = historyLiRegex.exec(xmlText)) !== null) {
    const block = match[0];
    if (
      /stEvt:/i.test(block) &&
      (matchesAiSignature(block) || /generative|firefly|inpaint|ai\s*mask|magic\s*editor|trainedAlgorithmic/i.test(block))
    ) {
      const paramMatch = /stEvt:parameters="([^"]*)"|stEvt:softwareAgent="([^"]*)"|stEvt:action="([^"]*)"/i.exec(block);
      const summary = paramMatch ? (paramMatch[1] || paramMatch[2] || paramMatch[3]) : block;
      aiFindings.push({
        id: `xmp-hist-${match.index}`,
        category: 'XMP AI / Generative Tag',
        segment: segmentLabel,
        tag: 'xmpMM:History (AI Edit Step)',
        value: truncateValue(summary),
        reason: 'Edit history logs a Generative Fill / AI enhancement step.',
        byteImpact: block.length,
        risk: 'MEDIUM',
        optionKey: 'stripIptcXmpAi',
      });
    }
  }
  if (applyScrub && options.stripIptcXmpAi) {
    cleaned = cleaned.replace(historyLiRegex, (block) => {
      if (
        /stEvt:/i.test(block) &&
        (matchesAiSignature(block) || /generative|firefly|inpaint|ai\s*mask|magic\s*editor|trainedAlgorithmic/i.test(block))
      ) {
        modified = true;
        return '';
      }
      return block;
    });
  }

  // Detect preserved non-AI XMP data (Lightroom edits, Copyright, Rating, Keywords)
  if (/crs:Version|crs:Exposure2012|crs:Temperature/i.test(cleaned)) {
    preserved.push({
      id: `pres-xmp-lr-${segmentLabel}`,
      group: 'Color & Pixels',
      tag: 'Lightroom / ACR Color Grade',
      value: 'Non-AI Camera Raw develop settings preserved',
      segment: segmentLabel,
    });
  }
  const rightsMatch = /<dc:rights[^>]*>[\s\S]*?<rdf:li[^>]*>([^<]+)<\/rdf:li>/i.exec(cleaned);
  if (rightsMatch && rightsMatch[1].trim() && !matchesAiSignature(rightsMatch[1])) {
    preserved.push({
      id: `pres-xmp-rights-${segmentLabel}`,
      group: 'Attribution & Date',
      tag: 'XMP Copyright Rights',
      value: truncateValue(rightsMatch[1].trim(), 80),
      segment: segmentLabel,
    });
  }
  const ratingMatch = /xmp:Rating="(\d)"/i.exec(cleaned);
  if (ratingMatch) {
    preserved.push({
      id: `pres-xmp-rating-${segmentLabel}`,
      group: 'Attribution & Date',
      tag: 'XMP Rating',
      value: `${ratingMatch[1]} / 5 Stars`,
      segment: segmentLabel,
    });
  }

  // Check if after removing AI tags the XMP packet has almost nothing meaningful left inside rdf:Description
  const strippedCheck = cleaned
    .replace(/<\?xpacket[\s\S]*?\?>/g, '')
    .replace(/xmlns:[a-z0-9_-]+="[^"]*"/gi, '')
    .replace(/<\/?(?:x:xmpmeta|rdf:RDF|rdf:Description|rdf:Seq|rdf:Bag|rdf:Alt|xmpMM:History)[^>]*>/gi, '')
    .replace(/\s+/g, '');
  const dropEntirePacket = modified && strippedCheck.length < 15;

  return {
    aiFindings,
    preserved,
    cleanedXml: cleaned,
    modified,
    dropEntirePacket,
  };
}

// --- JPEG Engine ---
function processJpeg(
  bytes: Uint8Array,
  options: ScrubOptions,
  applyScrub: boolean
): {
  aiFindings: AiFinding[];
  preservedFields: PreservedField[];
  segments: BinarySegmentInfo[];
  hasGps: boolean;
  outputBytes: Uint8Array;
} {
  const aiFindings: AiFinding[] = [];
  const preservedFields: PreservedField[] = [];
  const segments: BinarySegmentInfo[] = [];
  let hasGps = false;
  const outParts: Uint8Array[] = [];

  // SOI (FF D8)
  outParts.push(bytes.subarray(0, 2));
  segments.push({
    id: 'seg-soi',
    name: 'SOI (Start of Image)',
    marker: 'FF D8',
    offset: 0,
    length: 2,
    action: 'KEEP',
    note: 'JPEG header signature',
  });

  let pos = 2;
  let segIndex = 0;

  while (pos < bytes.length - 1) {
    if (bytes[pos] !== 0xff) {
      // Unexpected byte — preserve remainder verbatim to never corrupt image
      outParts.push(bytes.subarray(pos));
      break;
    }

    // Skip fill FF bytes
    let markerPos = pos;
    while (markerPos < bytes.length - 1 && bytes[markerPos] === 0xff) {
      markerPos++;
    }
    const marker = bytes[markerPos];
    const markerHex = `FF ${marker.toString(16).toUpperCase().padStart(2, '0')}`;

    // EOI
    if (marker === 0xd9) {
      outParts.push(bytes.subarray(pos, markerPos + 1));
      segments.push({
        id: `seg-eoi-${segIndex++}`,
        name: 'EOI (End of Image)',
        marker: markerHex,
        offset: pos,
        length: markerPos + 1 - pos,
        action: 'KEEP',
        note: 'End of JPEG stream',
      });
      pos = markerPos + 1;
      break;
    }

    // SOS (Start of Scan) — actual compressed pixel bitstream through end of file!
    if (marker === 0xda) {
      const rem = bytes.subarray(pos);
      outParts.push(rem);
      segments.push({
        id: `seg-sos-${segIndex++}`,
        name: 'SOS + Compressed Image Pixels',
        marker: markerHex,
        offset: pos,
        length: rem.length,
        action: 'KEEP',
        note: 'Bit-exact pixel scan data (zero re-encoding)',
      });
      preservedFields.push({
        id: 'pres-pixels-jpeg',
        group: 'Color & Pixels',
        tag: 'JPEG Image Pixels',
        value: `${(rem.length / 1024).toFixed(1)} KB lossless bitstream untouched`,
        segment: 'SOS · FF DA',
      });
      break;
    }

    // Standalone RST or TEM markers
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      outParts.push(bytes.subarray(pos, markerPos + 1));
      pos = markerPos + 1;
      continue;
    }

    if (markerPos + 2 >= bytes.length) {
      outParts.push(bytes.subarray(pos));
      break;
    }

    const segLength = (bytes[markerPos + 1] << 8) | bytes[markerPos + 2];
    const totalLen = markerPos + 1 + segLength - pos;
    const segEnd = Math.min(bytes.length, markerPos + 1 + segLength);
    const fullSeg = bytes.subarray(pos, segEnd);
    const payload = bytes.subarray(markerPos + 3, segEnd);

    // 1. APP11 (FF EB) — JUMBF / C2PA Content Credentials
    if (marker === 0xeb) {
      const asciiPeek = textDecoder.decode(payload.subarray(0, Math.min(payload.length, 512)));
      const isC2pa =
        /jumb|c2pa|c2ma|c2cl|c2as|content\s*credentials|jumd/i.test(asciiPeek) ||
        (payload.length >= 16 && bytesToAscii(payload, 4, 8) === 'jumb');

      if (isC2pa) {
        const labelMatch = /(c2pa\.[a-z0-9._-]+|Adobe\s*Firefly|Photoshop|OpenAI|Google\s*LLC|DALL-E|Midjourney)/i.exec(
          asciiPeek
        );
        aiFindings.push({
          id: `jpeg-app11-${pos}`,
          category: 'C2PA / Content Credentials',
          segment: 'APP11 · JUMBF',
          tag: 'c2pa.manifest (JUMBF Box)',
          value: labelMatch
            ? `C2PA cryptographic manifest detected (${labelMatch[1]}, ${(payload.length / 1024).toFixed(1)} KB)`
            : `JUMBF Content Credentials box (${(payload.length / 1024).toFixed(1)} KB)`,
          reason: 'Primary cryptographic AI provenance container read by Instagram, Threads, and TikTok.',
          byteImpact: totalLen,
          risk: 'HIGH',
          optionKey: 'stripC2pa',
        });

        const willStrip = options.stripC2pa;
        segments.push({
          id: `seg-${segIndex++}`,
          name: 'APP11 (JUMBF / C2PA)',
          marker: markerHex,
          offset: pos,
          length: totalLen,
          action: willStrip ? 'STRIP' : 'KEEP',
          note: willStrip ? 'Removing C2PA Content Credentials box' : 'Kept (C2PA strip disabled)',
        });

        if (!(applyScrub && willStrip)) {
          outParts.push(fullSeg);
        }
        pos = segEnd;
        continue;
      }
    }

    // 2. APP1 (FF E1) — EXIF or XMP or Extended XMP
    if (marker === 0xe1) {
      const exifHeader = bytesToAscii(payload, 0, 6);
      const xmpPrefix = 'http://ns.adobe.com/xap/1.0/';
      const extXmpPrefix = 'http://ns.adobe.com/xmp/extension/';

      if (exifHeader === 'Exif' && payload[4] === 0 && payload[5] === 0) {
        const tiffSlice = payload.subarray(6);
        const exifResult = parseAndScrubTiffExif(tiffSlice, 'APP1 · EXIF', options, applyScrub);
        aiFindings.push(...exifResult.aiFindings);
        preservedFields.push(...exifResult.preserved);
        if (exifResult.hasGps) hasGps = true;

        const willEdit =
          (exifResult.aiFindings.length > 0 && options.stripAiSoftwareAndPrompts) ||
          (exifResult.hasGps && options.stripGps);

        segments.push({
          id: `seg-${segIndex++}`,
          name: 'APP1 (Camera EXIF)',
          marker: markerHex,
          offset: pos,
          length: totalLen,
          action: willEdit ? 'SURGICAL_EDIT' : 'KEEP',
          note: willEdit
            ? 'Preserves Camera EXIF; blanks only AI tags / GPS in-place'
            : 'Authentic camera EXIF preserved untouched',
        });

        if (applyScrub && exifResult.modified) {
          const rebuilt = new Uint8Array(fullSeg.length);
          rebuilt.set(fullSeg.subarray(0, markerPos + 3 - pos + 6), 0);
          rebuilt.set(exifResult.cleanedExifPayload, markerPos + 3 - pos + 6);
          outParts.push(rebuilt);
        } else {
          outParts.push(fullSeg);
        }
        pos = segEnd;
        continue;
      }

      if (bytesToAscii(payload, 0, xmpPrefix.length) === xmpPrefix) {
        const xmlStart = xmpPrefix.length + 1; // after null byte
        const xmlText = textDecoder.decode(payload.subarray(xmlStart));
        const xmpRes = inspectAndScrubXmp(xmlText, 'APP1 · XMP', options, applyScrub);
        aiFindings.push(...xmpRes.aiFindings);
        preservedFields.push(...xmpRes.preserved);

        const hasTargets = xmpRes.aiFindings.some((f) => options[f.optionKey]);
        let action: BinarySegmentInfo['action'] = 'KEEP';
        if (hasTargets) {
          action = xmpRes.dropEntirePacket ? 'STRIP' : 'SURGICAL_EDIT';
        }

        segments.push({
          id: `seg-${segIndex++}`,
          name: 'APP1 (XMP Metadata)',
          marker: markerHex,
          offset: pos,
          length: totalLen,
          action,
          note: hasTargets
            ? action === 'STRIP'
              ? 'XMP packet only held AI declarations — removing cleanly'
              : 'Surgically strips AI XMP attributes while preserving non-AI tags'
            : 'No AI tags in XMP — preserved untouched',
        });

        if (applyScrub && xmpRes.modified) {
          if (!xmpRes.dropEntirePacket) {
            const newXmlBytes = textEncoder.encode(xmpRes.cleanedXml);
            const prefixBytes = payload.subarray(0, xmlStart);
            const newPayloadLen = prefixBytes.length + newXmlBytes.length + 2;
            if (newPayloadLen <= 65535) {
              const segHeader = new Uint8Array([0xff, 0xe1, (newPayloadLen >> 8) & 0xff, newPayloadLen & 0xff]);
              outParts.push(concatUint8Arrays([segHeader, prefixBytes, newXmlBytes]));
            } else {
              outParts.push(fullSeg);
            }
          }
        } else {
          outParts.push(fullSeg);
        }
        pos = segEnd;
        continue;
      }

      if (bytesToAscii(payload, 0, extXmpPrefix.length) === extXmpPrefix) {
        const textPeek = textDecoder.decode(payload.subarray(extXmpPrefix.length + 1));
        const isAiExt = /c2pa|trainedAlgorithmic|DigitalSourceType|Firefly|Generative/i.test(textPeek);
        if (isAiExt) {
          aiFindings.push({
            id: `jpeg-extxmp-${pos}`,
            category: 'XMP AI / Generative Tag',
            segment: 'APP1 · ExtXMP',
            tag: 'Extended XMP AI Payload',
            value: truncateValue(textPeek, 120),
            reason: 'Extended XMP chunk carries overflow C2PA or generative history metadata.',
            byteImpact: totalLen,
            risk: 'HIGH',
            optionKey: 'stripIptcXmpAi',
          });
        }
        const willStrip = isAiExt && options.stripIptcXmpAi;
        segments.push({
          id: `seg-${segIndex++}`,
          name: 'APP1 (Extended XMP)',
          marker: markerHex,
          offset: pos,
          length: totalLen,
          action: willStrip ? 'STRIP' : 'KEEP',
          note: willStrip ? 'Stripping AI Extended XMP overflow segment' : 'Preserved untouched',
        });
        if (!(applyScrub && willStrip)) {
          outParts.push(fullSeg);
        }
        pos = segEnd;
        continue;
      }
    }

    // 3. APP2 (FF E2) — ICC Color Profile (always preserved!)
    if (marker === 0xe2 && bytesToAscii(payload, 0, 11) === 'ICC_PROFILE') {
      preservedFields.push({
        id: `pres-icc-${pos}`,
        group: 'Color & Pixels',
        tag: 'ICC Color Profile',
        value: `Embedded ICC Profile (${(payload.length / 1024).toFixed(1)} KB) — protects skin tones`,
        segment: 'APP2 · ICC',
      });
      segments.push({
        id: `seg-${segIndex++}`,
        name: 'APP2 (ICC Color Profile)',
        marker: markerHex,
        offset: pos,
        length: totalLen,
        action: 'KEEP',
        note: 'Color profile preserved untouched',
      });
      outParts.push(fullSeg);
      pos = segEnd;
      continue;
    }

    // 4. APP13 (FF ED) — Photoshop IRB / IPTC-IIM
    if (marker === 0xed && bytesToAscii(payload, 0, 13) === 'Photoshop 3.0') {
      const decoded = textDecoder.decode(payload);
      const aiMatch = /(Made\s*with\s*Google\s*AI|Adobe\s*Firefly|Generative\s*Fill|trainedAlgorithmicMedia|Midjourney|DALL-?E|Galaxy\s*AI|Magic\s*Editor)/i.exec(
        decoded
      );
      if (aiMatch) {
        aiFindings.push({
          id: `jpeg-app13-${pos}`,
          category: 'IPTC AI Credit / Caption',
          segment: 'APP13 · IPTC',
          tag: 'IPTC:Credit / Source',
          value: aiMatch[1],
          reason: 'Legacy IPTC-IIM record flags image as AI-edited or AI-generated.',
          byteImpact: totalLen,
          risk: 'HIGH',
          optionKey: 'stripIptcXmpAi',
        });
      }
      const willStrip = Boolean(aiMatch) && options.stripIptcXmpAi;
      segments.push({
        id: `seg-${segIndex++}`,
        name: 'APP13 (IPTC / Photoshop IRB)',
        marker: markerHex,
        offset: pos,
        length: totalLen,
        action: willStrip ? 'STRIP' : 'KEEP',
        note: willStrip ? 'Removing AI-tainted IPTC credit record' : 'Preserved untouched',
      });
      if (!(applyScrub && willStrip)) {
        outParts.push(fullSeg);
      }
      pos = segEnd;
      continue;
    }

    // 5. COM (FF FE) — JPEG Comment (frequently used by SD / AI upscalers)
    if (marker === 0xfe) {
      const commentText = textDecoder.decode(payload).trim();
      const isAiComment = matchesAiSignature(commentText);
      if (isAiComment) {
        aiFindings.push({
          id: `jpeg-com-${pos}`,
          category: 'AI Prompt / Workflow',
          segment: 'COM · FF FE',
          tag: 'JPEG Comment',
          value: truncateValue(commentText),
          reason: 'JPEG comment contains AI model prompt, seed, or generation parameters.',
          byteImpact: totalLen,
          risk: 'HIGH',
          optionKey: 'stripAiSoftwareAndPrompts',
        });
      }
      const willStrip = isAiComment && options.stripAiSoftwareAndPrompts;
      segments.push({
        id: `seg-${segIndex++}`,
        name: 'COM (JPEG Comment)',
        marker: markerHex,
        offset: pos,
        length: totalLen,
        action: willStrip ? 'STRIP' : 'KEEP',
        note: willStrip ? 'Stripping AI prompt comment segment' : 'Non-AI comment preserved',
      });
      if (!(applyScrub && willStrip)) {
        outParts.push(fullSeg);
      }
      pos = segEnd;
      continue;
    }

    // All other structural JPEG segments (APP0 JFIF, DQT, DHT, SOF0/SOF2, DRI) — KEEP untouched
    const knownNames: Record<number, string> = {
      0xe0: 'APP0 (JFIF)',
      0xdb: 'DQT (Quantization Table)',
      0xc0: 'SOF0 (Baseline DCT Frame)',
      0xc2: 'SOF2 (Progressive DCT Frame)',
      0xc4: 'DHT (Huffman Table)',
      0xdd: 'DRI (Restart Interval)',
    };
    segments.push({
      id: `seg-${segIndex++}`,
      name: knownNames[marker] ?? `Segment ${markerHex}`,
      marker: markerHex,
      offset: pos,
      length: totalLen,
      action: 'KEEP',
      note: 'Structural image data preserved',
    });
    outParts.push(fullSeg);
    pos = segEnd;
  }

  return {
    aiFindings,
    preservedFields,
    segments,
    hasGps,
    outputBytes: applyScrub ? concatUint8Arrays(outParts) : bytes,
  };
}

// --- PNG Engine ---
function buildPngChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length);
  const view = new DataView(chunk.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i++) {
    chunk[4 + i] = type.charCodeAt(i);
  }
  chunk.set(data, 8);
  const crcVal = crc32(chunk.subarray(4, 8 + data.length));
  view.setUint32(8 + data.length, crcVal, false);
  return chunk;
}

function processPng(
  bytes: Uint8Array,
  options: ScrubOptions,
  applyScrub: boolean
): {
  aiFindings: AiFinding[];
  preservedFields: PreservedField[];
  segments: BinarySegmentInfo[];
  hasGps: boolean;
  outputBytes: Uint8Array;
} {
  const aiFindings: AiFinding[] = [];
  const preservedFields: PreservedField[] = [];
  const segments: BinarySegmentInfo[] = [];
  let hasGps = false;
  const outParts: Uint8Array[] = [bytes.subarray(0, 8)];

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 8;
  let chunkIdx = 0;
  let idatBytes = 0;
  let idatCount = 0;

  while (pos + 12 <= bytes.length) {
    const dataLen = view.getUint32(pos, false);
    const type = bytesToAscii(bytes, pos + 4, pos + 8);
    const totalLen = 12 + dataLen;
    if (pos + totalLen > bytes.length) {
      outParts.push(bytes.subarray(pos));
      break;
    }

    const fullChunk = bytes.subarray(pos, pos + totalLen);
    const data = bytes.subarray(pos + 8, pos + 8 + dataLen);

    // 1. caBX — C2PA Content Credentials chunk in PNG!
    if (type === 'caBX' || type === 'c2pa' || type === 'jumb') {
      aiFindings.push({
        id: `png-cabx-${pos}`,
        category: 'C2PA / Content Credentials',
        segment: `PNG · ${type}`,
        tag: `${type} (C2PA Chunk)`,
        value: `Embedded PNG Content Credentials (${(dataLen / 1024).toFixed(1)} KB)`,
        reason: 'Cryptographic C2PA manifest stored inside PNG chunk.',
        byteImpact: totalLen,
        risk: 'HIGH',
        optionKey: 'stripC2pa',
      });
      const willStrip = options.stripC2pa;
      segments.push({
        id: `png-${chunkIdx++}`,
        name: `${type} (C2PA Credentials)`,
        marker: type,
        offset: pos,
        length: totalLen,
        action: willStrip ? 'STRIP' : 'KEEP',
        note: willStrip ? 'Stripping PNG C2PA manifest chunk' : 'Kept (C2PA strip disabled)',
      });
      if (!(applyScrub && willStrip)) {
        outParts.push(fullChunk);
      }
      pos += totalLen;
      continue;
    }

    // 2. eXIf chunk — Camera EXIF inside PNG
    if (type === 'eXIf') {
      const exifRes = parseAndScrubTiffExif(data, 'PNG · eXIf', options, applyScrub);
      aiFindings.push(...exifRes.aiFindings);
      preservedFields.push(...exifRes.preserved);
      if (exifRes.hasGps) hasGps = true;

      const willEdit =
        (exifRes.aiFindings.length > 0 && options.stripAiSoftwareAndPrompts) ||
        (exifRes.hasGps && options.stripGps);

      segments.push({
        id: `png-${chunkIdx++}`,
        name: 'eXIf (Camera EXIF)',
        marker: 'eXIf',
        offset: pos,
        length: totalLen,
        action: willEdit ? 'SURGICAL_EDIT' : 'KEEP',
        note: willEdit ? 'Preserves Camera EXIF; cleans AI tags & recalculates CRC32' : 'Camera EXIF preserved',
      });

      if (applyScrub && exifRes.modified) {
        outParts.push(buildPngChunk('eXIf', exifRes.cleanedExifPayload));
      } else {
        outParts.push(fullChunk);
      }
      pos += totalLen;
      continue;
    }

    // 3. tEXt / iTXt / zTXt — Prompts, Workflows, XMP, Midjourney, DALL-E, Firefly
    if (type === 'tEXt' || type === 'iTXt' || type === 'zTXt') {
      let nullPos = data.indexOf(0);
      if (nullPos === -1) nullPos = Math.min(data.length, 64);
      const keyword = bytesToAscii(data, 0, nullPos);
      const lowerKey = keyword.toLowerCase();

      // XMP inside iTXt ("XML:com.adobe.xmp")
      if (type === 'iTXt' && lowerKey === 'xml:com.adobe.xmp') {
        // iTXt layout: keyword\0 + compFlag(1) + compMethod(1) + langTag\0 + transKey\0 + text
        let cursor = nullPos + 1;
        const compFlag = data[cursor] ?? 0;
        cursor += 2; // skip compFlag + compMethod
        while (cursor < data.length && data[cursor] !== 0) cursor++;
        cursor++; // past langTag null
        while (cursor < data.length && data[cursor] !== 0) cursor++;
        cursor++; // past translated keyword null

        if (compFlag === 0 && cursor <= data.length) {
          const headerBytes = data.subarray(0, cursor);
          const xmlText = textDecoder.decode(data.subarray(cursor));
          const xmpRes = inspectAndScrubXmp(xmlText, 'PNG · iTXt XMP', options, applyScrub);
          aiFindings.push(...xmpRes.aiFindings);
          preservedFields.push(...xmpRes.preserved);

          const hasTargets = xmpRes.aiFindings.some((f) => options[f.optionKey]);
          const action: BinarySegmentInfo['action'] = hasTargets
            ? xmpRes.dropEntirePacket
              ? 'STRIP'
              : 'SURGICAL_EDIT'
            : 'KEEP';

          segments.push({
            id: `png-${chunkIdx++}`,
            name: 'iTXt (XMP Metadata)',
            marker: 'iTXt',
            offset: pos,
            length: totalLen,
            action,
            note: hasTargets
              ? action === 'STRIP'
                ? 'Removing AI-only XMP chunk'
                : 'Surgically editing XMP & rebuilding PNG CRC32'
              : 'No AI tags in XMP — preserved',
          });

          if (applyScrub && xmpRes.modified) {
            if (!xmpRes.dropEntirePacket) {
              const rebuiltData = concatUint8Arrays([headerBytes, textEncoder.encode(xmpRes.cleanedXml)]);
              outParts.push(buildPngChunk('iTXt', rebuiltData));
            }
          } else {
            outParts.push(fullChunk);
          }
          pos += totalLen;
          continue;
        }
      }

      // Standard tEXt / iTXt / zTXt AI prompt / software chunks
      const rawValue =
        type === 'zTXt'
          ? `[Compressed zTXt chunk: "${keyword}", ${dataLen} bytes]`
          : textDecoder.decode(data.subarray(nullPos + 1)).replace(/\0+/g, ' ').trim();

      const isAiKey = AI_PNG_KEYS.has(lowerKey);
      const isAiContent = matchesAiSignature(rawValue) || matchesAiSignature(keyword);
      const isAiChunk = isAiKey || isAiContent;

      if (isAiChunk) {
        aiFindings.push({
          id: `png-txt-${pos}`,
          category: isAiKey ? 'AI Prompt / Workflow' : 'AI Software Signature',
          segment: `PNG · ${type}`,
          tag: `${type}:${keyword}`,
          value: truncateValue(rawValue),
          reason: isAiKey
            ? 'PNG metadata chunk contains AI generation prompt, workflow JSON, or model seed.'
            : 'PNG text chunk references an AI generator or generative tool.',
          byteImpact: totalLen,
          risk: 'HIGH',
          optionKey: 'stripAiSoftwareAndPrompts',
        });
      } else if (lowerKey === 'copyright' || lowerKey === 'author') {
        preservedFields.push({
          id: `pres-png-${pos}`,
          group: 'Attribution & Date',
          tag: `PNG ${keyword}`,
          value: truncateValue(rawValue, 80),
          segment: `PNG · ${type}`,
        });
      }

      const willStrip = isAiChunk && options.stripAiSoftwareAndPrompts;
      segments.push({
        id: `png-${chunkIdx++}`,
        name: `${type} ("${keyword}")`,
        marker: type,
        offset: pos,
        length: totalLen,
        action: willStrip ? 'STRIP' : 'KEEP',
        note: willStrip ? 'Stripping AI prompt/software text chunk' : 'Non-AI text chunk preserved',
      });

      if (!(applyScrub && willStrip)) {
        outParts.push(fullChunk);
      }
      pos += totalLen;
      continue;
    }

    // Color profile chunks
    if (type === 'iCCP' || type === 'sRGB') {
      preservedFields.push({
        id: `pres-png-color-${pos}`,
        group: 'Color & Pixels',
        tag: type === 'iCCP' ? 'Embedded ICC Color Profile' : 'sRGB Color Intent',
        value: type === 'iCCP' ? `${(dataLen / 1024).toFixed(1)} KB ICC profile untouched` : 'Standard sRGB chunk untouched',
        segment: `PNG · ${type}`,
      });
    }

    if (type === 'IDAT') {
      idatBytes += totalLen;
      idatCount++;
      outParts.push(fullChunk);
      pos += totalLen;
      continue;
    }

    // Flush grouped IDAT summary right before IEND
    if (type === 'IEND' && idatCount > 0) {
      segments.push({
        id: `png-idat-group`,
        name: `IDAT ×${idatCount} (Lossless Pixel Data)`,
        marker: 'IDAT',
        offset: pos - idatBytes,
        length: idatBytes,
        action: 'KEEP',
        note: 'Bit-exact PNG pixel data untouched',
      });
      preservedFields.push({
        id: 'pres-pixels-png',
        group: 'Color & Pixels',
        tag: 'PNG Pixel Data',
        value: `${(idatBytes / 1024).toFixed(1)} KB lossless IDAT chunks untouched`,
        segment: 'PNG · IDAT',
      });
    }

    segments.push({
      id: `png-${chunkIdx++}`,
      name: type === 'IHDR' ? 'IHDR (Image Header)' : type === 'IEND' ? 'IEND (Image End)' : `${type} Chunk`,
      marker: type,
      offset: pos,
      length: totalLen,
      action: 'KEEP',
      note: 'Essential PNG image structure preserved',
    });
    outParts.push(fullChunk);
    pos += totalLen;
  }

  return {
    aiFindings,
    preservedFields,
    segments,
    hasGps,
    outputBytes: applyScrub ? concatUint8Arrays(outParts) : bytes,
  };
}

// --- WebP Engine ---
function buildRiffChunk(fourCC: string, payload: Uint8Array): Uint8Array {
  const paddedLen = payload.length + (payload.length % 2);
  const chunk = new Uint8Array(8 + paddedLen);
  for (let i = 0; i < 4; i++) chunk[i] = fourCC.charCodeAt(i);
  const view = new DataView(chunk.buffer);
  view.setUint32(4, payload.length, true);
  chunk.set(payload, 8);
  return chunk;
}

function processWebp(
  bytes: Uint8Array,
  options: ScrubOptions,
  applyScrub: boolean
): {
  aiFindings: AiFinding[];
  preservedFields: PreservedField[];
  segments: BinarySegmentInfo[];
  hasGps: boolean;
  outputBytes: Uint8Array;
} {
  const aiFindings: AiFinding[] = [];
  const preservedFields: PreservedField[] = [];
  const segments: BinarySegmentInfo[] = [];
  let hasGps = false;

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunksOut: { fourCC: string; bytes: Uint8Array }[] = [];
  let pos = 12; // past RIFF <size> WEBP
  let idx = 0;
  let xmpKept = false;
  let exifKept = false;

  while (pos + 8 <= bytes.length) {
    const fourCC = bytesToAscii(bytes, pos, pos + 4);
    const chunkSize = view.getUint32(pos + 4, true);
    const paddedSize = chunkSize + (chunkSize % 2);
    const totalLen = 8 + paddedSize;
    if (pos + 8 + chunkSize > bytes.length) break;

    const fullChunk = bytes.subarray(pos, Math.min(bytes.length, pos + totalLen));
    const payload = bytes.subarray(pos + 8, pos + 8 + chunkSize);

    if (fourCC === 'C2PA' || fourCC === 'JUMB') {
      aiFindings.push({
        id: `webp-c2pa-${pos}`,
        category: 'C2PA / Content Credentials',
        segment: `WEBP · ${fourCC}`,
        tag: `${fourCC} RIFF Chunk`,
        value: `WebP Content Credentials (${(chunkSize / 1024).toFixed(1)} KB)`,
        reason: 'Cryptographic C2PA provenance chunk inside WebP container.',
        byteImpact: totalLen,
        risk: 'HIGH',
        optionKey: 'stripC2pa',
      });
      const willStrip = options.stripC2pa;
      segments.push({
        id: `webp-${idx++}`,
        name: `${fourCC} (C2PA Credentials)`,
        marker: fourCC,
        offset: pos,
        length: totalLen,
        action: willStrip ? 'STRIP' : 'KEEP',
        note: willStrip ? 'Removing WebP C2PA chunk' : 'Kept (C2PA strip disabled)',
      });
      if (!(applyScrub && willStrip)) {
        chunksOut.push({ fourCC, bytes: fullChunk });
      }
      pos += totalLen;
      continue;
    }

    if (fourCC === 'XMP ') {
      const xmlText = textDecoder.decode(payload);
      const xmpRes = inspectAndScrubXmp(xmlText, 'WEBP · XMP', options, applyScrub);
      aiFindings.push(...xmpRes.aiFindings);
      preservedFields.push(...xmpRes.preserved);

      const hasTargets = xmpRes.aiFindings.some((f) => options[f.optionKey]);
      const action: BinarySegmentInfo['action'] = hasTargets
        ? xmpRes.dropEntirePacket
          ? 'STRIP'
          : 'SURGICAL_EDIT'
        : 'KEEP';

      segments.push({
        id: `webp-${idx++}`,
        name: 'XMP (Metadata Chunk)',
        marker: 'XMP ',
        offset: pos,
        length: totalLen,
        action,
        note: hasTargets
          ? action === 'STRIP'
            ? 'Removing AI-only XMP chunk & updating VP8X flags'
            : 'Surgically stripping AI XMP fields'
          : 'No AI tags found — preserved',
      });

      if (applyScrub && xmpRes.modified) {
        if (!xmpRes.dropEntirePacket) {
          chunksOut.push({ fourCC, bytes: buildRiffChunk('XMP ', textEncoder.encode(xmpRes.cleanedXml)) });
          xmpKept = true;
        }
      } else {
        chunksOut.push({ fourCC, bytes: fullChunk });
        xmpKept = true;
      }
      pos += totalLen;
      continue;
    }

    if (fourCC === 'EXIF') {
      // Some WebP EXIF chunks start with "Exif\0\0", others start directly with TIFF "II"/"MM"
      const hasExifPrefix = bytesToAscii(payload, 0, 4) === 'Exif' && payload[4] === 0 && payload[5] === 0;
      const tiffSlice = hasExifPrefix ? payload.subarray(6) : payload;
      const exifRes = parseAndScrubTiffExif(tiffSlice, 'WEBP · EXIF', options, applyScrub);
      aiFindings.push(...exifRes.aiFindings);
      preservedFields.push(...exifRes.preserved);
      if (exifRes.hasGps) hasGps = true;

      const willEdit =
        (exifRes.aiFindings.length > 0 && options.stripAiSoftwareAndPrompts) ||
        (exifRes.hasGps && options.stripGps);

      segments.push({
        id: `webp-${idx++}`,
        name: 'EXIF (Camera Metadata)',
        marker: 'EXIF',
        offset: pos,
        length: totalLen,
        action: willEdit ? 'SURGICAL_EDIT' : 'KEEP',
        note: willEdit ? 'Preserves Camera EXIF; blanks AI tags in-place' : 'Camera EXIF preserved',
      });

      if (applyScrub && exifRes.modified) {
        const rebuiltPayload = hasExifPrefix
          ? concatUint8Arrays([payload.subarray(0, 6), exifRes.cleanedExifPayload])
          : exifRes.cleanedExifPayload;
        chunksOut.push({ fourCC, bytes: buildRiffChunk('EXIF', rebuiltPayload) });
      } else {
        chunksOut.push({ fourCC, bytes: fullChunk });
      }
      exifKept = true;
      pos += totalLen;
      continue;
    }

    if (fourCC === 'ICCP') {
      preservedFields.push({
        id: `pres-webp-icc-${pos}`,
        group: 'Color & Pixels',
        tag: 'ICC Color Profile',
        value: `${(chunkSize / 1024).toFixed(1)} KB ICC profile untouched`,
        segment: 'WEBP · ICCP',
      });
    }
    if (fourCC === 'VP8 ' || fourCC === 'VP8L') {
      preservedFields.push({
        id: `pres-webp-pix-${pos}`,
        group: 'Color & Pixels',
        tag: 'WebP Pixel Bitstream',
        value: `${(chunkSize / 1024).toFixed(1)} KB lossless ${fourCC.trim()} payload untouched`,
        segment: `WEBP · ${fourCC.trim()}`,
      });
    }

    segments.push({
      id: `webp-${idx++}`,
      name: `${fourCC.trim()} Chunk`,
      marker: fourCC,
      offset: pos,
      length: totalLen,
      action: 'KEEP',
      note: 'WebP visual/structural chunk preserved',
    });
    chunksOut.push({ fourCC, bytes: fullChunk });
    pos += totalLen;
  }

  if (!applyScrub) {
    return { aiFindings, preservedFields, segments, hasGps, outputBytes: bytes };
  }

  // Update VP8X flags if XMP was dropped
  const finalChunks = chunksOut.map((c) => {
    if (c.fourCC === 'VP8X' && c.bytes.length >= 18) {
      const copy = new Uint8Array(c.bytes);
      let flags = copy[8];
      if (!xmpKept) flags &= ~0x04;
      if (!exifKept) flags &= ~0x08;
      copy[8] = flags;
      return copy;
    }
    return c.bytes;
  });

  const body = concatUint8Arrays(finalChunks);
  const riffHeader = new Uint8Array(12);
  riffHeader.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  new DataView(riffHeader.buffer).setUint32(4, body.length + 4, true);
  riffHeader.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP

  return {
    aiFindings,
    preservedFields,
    segments,
    hasGps,
    outputBytes: concatUint8Arrays([riffHeader, body]),
  };
}

// --- GIF Engine ---
function processGif(
  bytes: Uint8Array,
  options: ScrubOptions,
  applyScrub: boolean
): {
  aiFindings: AiFinding[];
  preservedFields: PreservedField[];
  segments: BinarySegmentInfo[];
  hasGps: boolean;
  outputBytes: Uint8Array;
} {
  const aiFindings: AiFinding[] = [];
  const preservedFields: PreservedField[] = [];
  const segments: BinarySegmentInfo[] = [];
  const outParts: Uint8Array[] = [];

  const headerText = bytesToAscii(bytes, 0, 6);
  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  const packed = bytes[10];

  outParts.push(bytes.subarray(0, 13));
  segments.push({
    id: 'gif-header',
    name: 'GIF Header + Logical Screen Descriptor',
    marker: headerText,
    offset: 0,
    length: 13,
    action: 'KEEP',
    note: `${width}×${height} canvas`,
  });

  let pos = 13;
  if (packed & 0x80) {
    const gctSize = 3 * 2 ** ((packed & 0x07) + 1);
    outParts.push(bytes.subarray(pos, pos + gctSize));
    segments.push({
      id: 'gif-gct',
      name: 'Global Color Table',
      marker: 'GCT',
      offset: pos,
      length: gctSize,
      action: 'KEEP',
      note: 'Palette preserved',
    });
    pos += gctSize;
  }

  let blockIdx = 0;
  let frameCount = 0;
  let frameBytes = 0;

  while (pos < bytes.length) {
    const introducer = bytes[pos];

    if (introducer === 0x3b) {
      outParts.push(bytes.subarray(pos, pos + 1));
      segments.push({
        id: `gif-trailer-${blockIdx++}`,
        name: 'Trailer (End of GIF)',
        marker: '3B',
        offset: pos,
        length: 1,
        action: 'KEEP',
        note: 'End of GIF stream',
      });
      pos += 1;
      break;
    }

    if (introducer === 0x21) {
      const label = bytes[pos + 1];
      const slices: Uint8Array[] = [];
      let p = pos + 2;
      while (p < bytes.length && bytes[p] !== 0) {
        const sz = bytes[p];
        slices.push(bytes.subarray(p + 1, p + 1 + sz));
        p += 1 + sz;
      }
      p += 1; // block terminator
      const totalLen = p - pos;
      const full = bytes.subarray(pos, p);
      const dataText = textDecoder.decode(concatUint8Arrays(slices));

      if (label === 0xfe) {
        const isAi = matchesAiSignature(dataText);
        if (isAi) {
          aiFindings.push({
            id: `gif-comment-${pos}`,
            category: 'AI Prompt / Workflow',
            segment: 'GIF · Comment',
            tag: 'GIF Comment Extension',
            value: truncateValue(dataText),
            reason: 'GIF comment block contains an AI prompt or generator signature.',
            byteImpact: totalLen,
            risk: 'HIGH',
            optionKey: 'stripAiSoftwareAndPrompts',
          });
        }
        const willStrip = isAi && options.stripAiSoftwareAndPrompts;
        segments.push({
          id: `gif-${blockIdx++}`,
          name: 'Comment Extension (0xFE)',
          marker: '21 FE',
          offset: pos,
          length: totalLen,
          action: willStrip ? 'STRIP' : 'KEEP',
          note: willStrip ? 'Stripping AI comment block' : 'Comment preserved',
        });
        if (!(applyScrub && willStrip)) outParts.push(full);
      } else if (label === 0xff) {
        const appId = bytesToAscii(bytes, pos + 2, pos + 13);
        const isXmp = /xmp/i.test(appId) || /<x:xmpmeta/i.test(dataText);
        const isAi = matchesAiSignature(dataText) || matchesAiSignature(appId);
        if (isAi) {
          aiFindings.push({
            id: `gif-app-${pos}`,
            category: 'XMP AI / Generative Tag',
            segment: 'GIF · Application',
            tag: `GIF Application Extension (${appId.trim() || 'Unknown'})`,
            value: truncateValue(dataText),
            reason: 'GIF application extension carries AI or C2PA provenance data.',
            byteImpact: totalLen,
            risk: 'HIGH',
            optionKey: 'stripIptcXmpAi',
          });
        } else if (isXmp) {
          preservedFields.push({
            id: `pres-gif-xmp-${pos}`,
            group: 'Attribution & Date',
            tag: 'GIF XMP Metadata',
            value: 'Non-AI XMP packet preserved',
            segment: 'GIF · Application',
          });
        }
        const willStrip = isAi && options.stripIptcXmpAi;
        segments.push({
          id: `gif-${blockIdx++}`,
          name: `Application Extension (${appId.trim() || '0xFF'})`,
          marker: '21 FF',
          offset: pos,
          length: totalLen,
          action: willStrip ? 'STRIP' : 'KEEP',
          note: willStrip ? 'Stripping AI application extension' : 'Application extension preserved',
        });
        if (!(applyScrub && willStrip)) outParts.push(full);
      } else if (label === 0x01) {
        const isAi = matchesAiSignature(dataText);
        if (isAi) {
          aiFindings.push({
            id: `gif-plaintext-${pos}`,
            category: 'AI Prompt / Workflow',
            segment: 'GIF · Plain Text',
            tag: 'GIF Plain Text Extension',
            value: truncateValue(dataText),
            reason: 'GIF plain-text block contains an AI prompt or generator signature.',
            byteImpact: totalLen,
            risk: 'HIGH',
            optionKey: 'stripAiSoftwareAndPrompts',
          });
        }
        const willStrip = isAi && options.stripAiSoftwareAndPrompts;
        segments.push({
          id: `gif-${blockIdx++}`,
          name: 'Plain Text Extension (0x01)',
          marker: '21 01',
          offset: pos,
          length: totalLen,
          action: willStrip ? 'STRIP' : 'KEEP',
          note: willStrip ? 'Stripping AI text block' : 'Text block preserved',
        });
        if (!(applyScrub && willStrip)) outParts.push(full);
      } else {
        segments.push({
          id: `gif-${blockIdx++}`,
          name:
            label === 0xf9
              ? 'Graphic Control Extension (0xF9)'
              : `Extension (0x${label.toString(16).toUpperCase().padStart(2, '0')})`,
          marker: `21 ${label.toString(16).toUpperCase().padStart(2, '0')}`,
          offset: pos,
          length: totalLen,
          action: 'KEEP',
          note: 'Animation control preserved',
        });
        outParts.push(full);
      }
      pos = p;
      continue;
    }

    if (introducer === 0x2c) {
      const framePacked = bytes[pos + 9];
      let p = pos + 10;
      if (framePacked & 0x80) {
        p += 3 * 2 ** ((framePacked & 0x07) + 1);
      }
      p += 1; // LZW minimum code size
      while (p < bytes.length && bytes[p] !== 0) {
        p += 1 + bytes[p];
      }
      p += 1; // terminator
      const totalLen = p - pos;
      frameCount++;
      frameBytes += totalLen;
      outParts.push(bytes.subarray(pos, p));
      pos = p;
      continue;
    }

    // Unknown byte — preserve remainder verbatim
    outParts.push(bytes.subarray(pos));
    break;
  }

  if (frameCount > 0) {
    segments.push({
      id: 'gif-frames',
      name: `Image Frames ×${frameCount} (Pixel Data)`,
      marker: '2C',
      offset: Math.max(0, bytes.length - frameBytes),
      length: frameBytes,
      action: 'KEEP',
      note: 'GIF frame pixel data untouched',
    });
    preservedFields.push({
      id: 'pres-pixels-gif',
      group: 'Color & Pixels',
      tag: 'GIF Pixel Frames',
      value: `${frameCount} frame${frameCount === 1 ? '' : 's'} · ${(frameBytes / 1024).toFixed(1)} KB untouched`,
      segment: 'GIF · Frames',
    });
  }

  return {
    aiFindings,
    preservedFields,
    segments,
    hasGps: false,
    outputBytes: applyScrub ? concatUint8Arrays(outParts) : bytes,
  };
}

// --- Risk Calculation ---
function computeRisk(aiFindings: AiFinding[]): { riskLevel: RiskLevel; riskSummary: string } {
  if (aiFindings.length === 0) {
    return {
      riskLevel: 'CLEAN',
      riskSummary: 'No AI metadata triggers found — ready for Instagram & social uploads.',
    };
  }
  const hasHigh = aiFindings.some((f) => f.risk === 'HIGH');
  if (hasHigh) {
    return {
      riskLevel: 'HIGH',
      riskSummary: `${aiFindings.length} AI trigger${aiFindings.length > 1 ? 's' : ''} detected — high likelihood of receiving an "AI Info" warning label on Instagram.`,
    };
  }
  return {
    riskLevel: 'MEDIUM',
    riskSummary: `${aiFindings.length} AI software signature${aiFindings.length > 1 ? 's' : ''} detected — recommended to scrub before posting.`,
  };
}

function getMimeType(format: ImageFormat): string {
  if (format === 'JPEG') return 'image/jpeg';
  if (format === 'PNG') return 'image/png';
  if (format === 'WEBP') return 'image/webp';
  if (format === 'GIF') return 'image/gif';
  return 'application/octet-stream';
}

// --- Public API: Analyze Image ---
export function analyzeImageBytes(
  bytes: Uint8Array,
  width: number,
  height: number,
  options: ScrubOptions = DEFAULT_SCRUB_OPTIONS
): ImageAnalysisResult {
  const format = detectImageFormat(bytes);
  const mimeType = getMimeType(format);

  let aiFindings: AiFinding[] = [];
  let preservedFields: PreservedField[] = [];
  let segments: BinarySegmentInfo[] = [];
  let hasGps = false;

  if (format === 'JPEG') {
    const res = processJpeg(bytes, options, false);
    aiFindings = res.aiFindings;
    preservedFields = res.preservedFields;
    segments = res.segments;
    hasGps = res.hasGps;
  } else if (format === 'PNG') {
    const res = processPng(bytes, options, false);
    aiFindings = res.aiFindings;
    preservedFields = res.preservedFields;
    segments = res.segments;
    hasGps = res.hasGps;
  } else if (format === 'WEBP') {
    const res = processWebp(bytes, options, false);
    aiFindings = res.aiFindings;
    preservedFields = res.preservedFields;
    segments = res.segments;
    hasGps = res.hasGps;
  } else if (format === 'GIF') {
    const res = processGif(bytes, options, false);
    aiFindings = res.aiFindings;
    preservedFields = res.preservedFields;
    segments = res.segments;
    hasGps = res.hasGps;
  }

  // Deduplicate preserved fields by id
  const uniquePreserved = Array.from(new Map(preservedFields.map((p) => [p.id, p])).values());
  const { riskLevel, riskSummary } = computeRisk(aiFindings);

  return {
    format,
    mimeType,
    width,
    height,
    originalSize: bytes.length,
    aiFindings,
    preservedFields: uniquePreserved,
    segments,
    riskLevel,
    riskSummary,
    hasGps,
  };
}

// --- Public API: Surgically Scrub AI Metadata Only ---
export function scrubAiMetadata(
  bytes: Uint8Array,
  width: number,
  height: number,
  options: ScrubOptions
): ScrubbedResult {
  const format = detectImageFormat(bytes);
  const mimeType = getMimeType(format);
  let cleanedBytes = bytes;
  let beforeCount = 0;

  if (format === 'JPEG') {
    const res = processJpeg(bytes, options, true);
    cleanedBytes = res.outputBytes;
    beforeCount = res.aiFindings.length;
  } else if (format === 'PNG') {
    const res = processPng(bytes, options, true);
    cleanedBytes = res.outputBytes;
    beforeCount = res.aiFindings.length;
  } else if (format === 'WEBP') {
    const res = processWebp(bytes, options, true);
    cleanedBytes = res.outputBytes;
    beforeCount = res.aiFindings.length;
  }

  // Independently re-parse the cleaned bytes to verify 100% genuine removal & intact EXIF!
  const verification = analyzeImageBytes(cleanedBytes, width, height, options);
  const blobPart = new Uint8Array(cleanedBytes.byteLength);
  blobPart.set(cleanedBytes);
  const cleanedBlob = new Blob([blobPart], { type: mimeType });
  const cleanedUrl = URL.createObjectURL(cleanedBlob);

  return {
    cleanedBytes,
    cleanedBlob,
    cleanedUrl,
    cleanedSize: cleanedBytes.length,
    bytesRemoved: Math.max(0, bytes.length - cleanedBytes.length),
    removedCount: Math.max(0, beforeCount - verification.aiFindings.length),
    verification,
  };
}

/**
 * Extracts the camera EXIF payload from a clean (AI-free) JPEG/PNG so it can be
 * re-attached to a re-encoded image after edits (crop/resize/rotate/enhance).
 * Returns null for other formats (GIF/WebP) — re-attach is not supported there.
 */
export function extractCleanedExifPayload(
  bytes: Uint8Array,
  options: ScrubOptions
): { kind: 'jpeg-app1' | 'png-exif'; payload: Uint8Array } | null {
  const fmt = detectImageFormat(bytes);

  if (fmt === 'JPEG') {
    let pos = 2;
    while (pos < bytes.length - 1) {
      if (bytes[pos] !== 0xff) break;
      let markerPos = pos;
      while (markerPos < bytes.length - 1 && bytes[markerPos] === 0xff) markerPos++;
      const marker = bytes[markerPos];
      if (marker === 0xd9 || marker === 0xda) break;
      if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        pos = markerPos + 1;
        continue;
      }
      if (markerPos + 2 >= bytes.length) break;
      const segLength = (bytes[markerPos + 1] << 8) | bytes[markerPos + 2];
      const segEnd = Math.min(bytes.length, markerPos + 1 + segLength);
      const payload = bytes.subarray(markerPos + 3, segEnd);

      if (marker === 0xe1 && bytesToAscii(payload, 0, 6) === 'Exif' && payload[4] === 0 && payload[5] === 0) {
        const tiffSlice = payload.subarray(6);
        const exifResult = parseAndScrubTiffExif(tiffSlice, 'APP1 · EXIF', options, true);
        const prefix = bytes.subarray(pos, markerPos + 3);
        const rebuilt = concatUint8Arrays([prefix, exifResult.cleanedExifPayload]);
        return { kind: 'jpeg-app1', payload: rebuilt };
      }
      pos = segEnd;
    }
    return null;
  }

  if (fmt === 'PNG') {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = 8;
    while (pos + 12 <= bytes.length) {
      const dataLen = view.getUint32(pos, false);
      const type = bytesToAscii(bytes, pos + 4, pos + 8);
      const totalLen = 12 + dataLen;
      if (pos + totalLen > bytes.length) break;
      if (type === 'eXIf') {
        const data = bytes.subarray(pos + 8, pos + 8 + dataLen);
        const exifResult = parseAndScrubTiffExif(data, 'PNG · eXIf', options, true);
        return { kind: 'png-exif', payload: buildPngChunk('eXIf', exifResult.cleanedExifPayload) };
      }
      pos += totalLen;
    }
    return null;
  }

  return null;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function getCleanFileName(originalName: string): string {
  const dot = originalName.lastIndexOf('.');
  if (dot === -1) return `${originalName}_puremeta`;
  return `${originalName.slice(0, dot)}_clean${originalName.slice(dot)}`;
}
