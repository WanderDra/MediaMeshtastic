/**
 * Photo compression for sending over the mesh: a JPEG no larger than
 * `maxBytes` and no wider or taller than `maxDimension` pixels. The best
 * quality that fits is searched for; when even the lowest quality is too
 * big, the photo is scaled down until it fits.
 */

export interface ImageCompressionSettings {
  /** Largest JPEG to send, in bytes. */
  readonly maxBytes: number;
  /** Longest side, in pixels; smaller photos aren't enlarged. */
  readonly maxDimension: number;
}

export interface NumberRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
}

/** Up to 4 KB, at most 32 messages of 200 bytes with a full caption. */
export const IMAGE_MAX_BYTES_RANGE: NumberRange = {
  min: 384,
  max: 4096,
  step: 128,
};
export const IMAGE_MAX_DIMENSION_RANGE: NumberRange = {
  min: 32,
  max: 480,
  step: 16,
};
export const DEFAULT_IMAGE_COMPRESSION: ImageCompressionSettings = {
  maxBytes: 1024,
  maxDimension: 128,
};

export const MIN_JPEG_QUALITY = 0.05;
export const MAX_JPEG_QUALITY = 0.92;
const QUALITY_STEPS = 6;
const SHRINK = 0.8;
const MAX_SHRINKS = 16;

/** `value` clamped into `range` and snapped to its steps. */
export const clampToRange = (value: number, range: NumberRange): number => {
  const steps = Math.round((value - range.min) / range.step);
  return Math.min(
    range.max,
    Math.max(range.min, range.min + steps * range.step),
  );
};

/** Stored settings, validated; anything malformed falls back to defaults. */
export const parseImageCompression = (
  value: unknown,
): ImageCompressionSettings => {
  if (typeof value !== "object" || value === null) {
    return DEFAULT_IMAGE_COMPRESSION;
  }
  const { maxBytes, maxDimension } = value as Record<string, unknown>;
  return {
    maxBytes:
      typeof maxBytes === "number" && Number.isFinite(maxBytes)
        ? clampToRange(maxBytes, IMAGE_MAX_BYTES_RANGE)
        : DEFAULT_IMAGE_COMPRESSION.maxBytes,
    maxDimension:
      typeof maxDimension === "number" && Number.isFinite(maxDimension)
        ? clampToRange(maxDimension, IMAGE_MAX_DIMENSION_RANGE)
        : DEFAULT_IMAGE_COMPRESSION.maxDimension,
  };
};

/** `width` × `height` scaled to fit within `max` on its longest side. */
export const fitWithin = (
  width: number,
  height: number,
  max: number,
): { width: number; height: number } => {
  const scale = Math.min(1, max / Math.max(width, height, 1));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

const isMetadataMarker = (marker: number): boolean =>
  (marker >= 0xe0 && marker <= 0xef) || marker === 0xfe;

/**
 * The JPEG without its application (APP0–APP15: JFIF, Exif, ICC profile)
 * and comment segments. Browsers decode it the same, but it's several
 * hundred bytes smaller: Chromium adds a 472-byte ICC profile to every
 * JPEG it encodes. Anything it can't parse comes back unchanged.
 */
export const stripJpegMetadata = (jpeg: Uint8Array): Uint8Array => {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    return jpeg;
  }
  const kept: Uint8Array[] = [jpeg.subarray(0, 2)];
  let pos = 2;
  while (pos + 1 < jpeg.length) {
    if (jpeg[pos] !== 0xff) {
      return jpeg;
    }
    const marker = jpeg[pos + 1] ?? 0;
    if (marker === 0xff) {
      // Fill byte before a marker.
      pos++;
      continue;
    }
    if (marker === 0xda) {
      // Start of scan: the compressed image data runs to the end.
      kept.push(jpeg.subarray(pos));
      const out = new Uint8Array(
        kept.reduce((sum, part) => sum + part.length, 0),
      );
      let offset = 0;
      for (const part of kept) {
        out.set(part, offset);
        offset += part.length;
      }
      return out;
    }
    if (pos + 3 >= jpeg.length) {
      return jpeg;
    }
    const length = ((jpeg[pos + 2] ?? 0) << 8) | (jpeg[pos + 3] ?? 0);
    const end = pos + 2 + length;
    if (length < 2 || end > jpeg.length) {
      return jpeg;
    }
    if (!isMetadataMarker(marker)) {
      kept.push(jpeg.subarray(pos, end));
    }
    pos = end;
  }
  return jpeg;
};

/** Renders the photo at `width` × `height` as a JPEG of `quality` (0–1). */
export type JpegEncoder = (
  width: number,
  height: number,
  quality: number,
) => Promise<Uint8Array>;

export interface CompressedImage {
  readonly jpeg: Uint8Array;
  readonly width: number;
  readonly height: number;
  /** JPEG quality used, 0–1. */
  readonly quality: number;
}

const bestQuality = async (
  width: number,
  height: number,
  maxBytes: number,
  encode: JpegEncoder,
): Promise<CompressedImage | undefined> => {
  const top = await encode(width, height, MAX_JPEG_QUALITY);
  if (top.length <= maxBytes) {
    return { jpeg: top, width, height, quality: MAX_JPEG_QUALITY };
  }
  const floor = await encode(width, height, MIN_JPEG_QUALITY);
  if (floor.length > maxBytes) {
    return undefined;
  }
  let best = { jpeg: floor, quality: MIN_JPEG_QUALITY };
  let low = MIN_JPEG_QUALITY;
  let high = MAX_JPEG_QUALITY;
  for (let step = 0; step < QUALITY_STEPS; step++) {
    const quality = (low + high) / 2;
    const jpeg = await encode(width, height, quality);
    if (jpeg.length <= maxBytes) {
      best = { jpeg, quality };
      low = quality;
    } else {
      high = quality;
    }
  }
  return { ...best, width, height };
};

/**
 * The largest, best-quality JPEG of a `source.width` × `source.height`
 * photo within `settings`, or undefined if not even a 1×1 one fits.
 */
export const compressToFit = async (
  source: { readonly width: number; readonly height: number },
  settings: ImageCompressionSettings,
  encode: JpegEncoder,
): Promise<CompressedImage | undefined> => {
  let { width, height } = fitWithin(
    source.width,
    source.height,
    settings.maxDimension,
  );
  for (let shrink = 0; shrink <= MAX_SHRINKS; shrink++) {
    const fitted = await bestQuality(width, height, settings.maxBytes, encode);
    if (fitted) {
      return fitted;
    }
    if (width === 1 && height === 1) {
      return undefined;
    }
    width = Math.max(1, Math.round(width * SHRINK));
    height = Math.max(1, Math.round(height * SHRINK));
  }
  return undefined;
};

/** A decoded photo the browser can re-encode at any size and quality. */
export interface ImageSource {
  readonly width: number;
  readonly height: number;
  readonly encode: JpegEncoder;
  /** Frees the decoded photo. */
  close(): void;
}

type DrawingContext =
  | CanvasRenderingContext2D
  | OffscreenCanvasRenderingContext2D;

const draw = (
  context: DrawingContext,
  bitmap: ImageBitmap,
  width: number,
  height: number,
) => {
  // JPEG has no transparency: transparent areas turn white, not black.
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
};

const renderJpeg = (
  bitmap: ImageBitmap,
  width: number,
  height: number,
  quality: number,
): Promise<Blob> => {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext("2d");
    if (!context) {
      return Promise.reject(new Error("No 2D canvas"));
    }
    draw(context, bitmap, width, height);
    return canvas.convertToBlob({ type: "image/jpeg", quality });
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    return Promise.reject(new Error("No 2D canvas"));
  }
  draw(context, bitmap, width, height);
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) =>
        blob ? resolve(blob) : reject(new Error("JPEG encoding failed")),
      "image/jpeg",
      quality,
    );
  });
};

/** Decodes a picked file (turned upright per its Exif orientation). */
export const loadImageSource = async (file: Blob): Promise<ImageSource> => {
  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
  });
  return {
    width: bitmap.width,
    height: bitmap.height,
    encode: async (width, height, quality) => {
      const blob = await renderJpeg(bitmap, width, height, quality);
      return stripJpegMetadata(new Uint8Array(await blob.arrayBuffer()));
    },
    close: () => bitmap.close(),
  };
};
