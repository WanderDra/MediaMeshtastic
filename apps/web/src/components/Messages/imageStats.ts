import { countImageParts } from "@core/messaging/imageMessage.ts";
import { IMAGE_PART_INTERVAL_MS } from "@core/messaging/imageSend.ts";

/** A byte count in the reader's locale: "960 byte", "1.2 kB". */
export const formatBytes = (bytes: number, locale: string): string =>
  bytes < 1000
    ? new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "byte",
        unitDisplay: "short",
      }).format(bytes)
    : new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "kilobyte",
        unitDisplay: "short",
        maximumFractionDigits: 1,
      }).format(bytes / 1000);

/** About how long `parts` take to leave the radio, one per interval. */
export const formatSendTime = (parts: number, locale: string): string => {
  const seconds = Math.ceil((parts * IMAGE_PART_INTERVAL_MS) / 1000);
  return seconds < 120
    ? new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "second",
        unitDisplay: "short",
      }).format(seconds)
    : new Intl.NumberFormat(locale, {
        style: "unit",
        unit: "minute",
        unitDisplay: "short",
        maximumFractionDigits: 1,
      }).format(seconds / 60);
};

export interface ImageStats {
  readonly size: string;
  readonly width: number;
  readonly height: number;
  /** Text messages the photo and caption take. */
  readonly parts: number;
  readonly time: string;
}

export const imageStats = (
  image: {
    readonly jpeg: Uint8Array;
    readonly width: number;
    readonly height: number;
  },
  caption: string,
  locale: string,
): ImageStats => {
  const parts = countImageParts(image.jpeg.length, caption);
  return {
    size: formatBytes(image.jpeg.length, locale),
    width: image.width,
    height: image.height,
    parts,
    time: formatSendTime(parts, locale),
  };
};
