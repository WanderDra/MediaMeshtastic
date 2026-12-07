import { describe, expect, it, vi } from "vitest";
import {
  compressToFit,
  DEFAULT_IMAGE_COMPRESSION,
  fitWithin,
  type JpegEncoder,
  MAX_JPEG_QUALITY,
  MIN_JPEG_QUALITY,
  parseImageCompression,
  stripJpegMetadata,
} from "./imageCompression.ts";

const segment = (marker: number, body: number[]): number[] => [
  0xff,
  marker,
  (body.length + 2) >> 8,
  (body.length + 2) & 0xff,
  ...body,
];

describe("stripJpegMetadata", () => {
  it("drops APPn and comment segments and keeps the rest", () => {
    const quant = segment(0xdb, [0, 1, 2]);
    const frame = segment(0xc0, [8, 0, 1]);
    const scan = [0xff, 0xda, 0, 3, 9, 0x12, 0x34, 0xff, 0xd9];
    const jpeg = new Uint8Array([
      0xff,
      0xd8,
      ...segment(0xe0, [0x4a, 0x46, 0x49, 0x46, 0]),
      ...segment(0xe2, new Array(40).fill(7)),
      ...quant,
      ...segment(0xfe, [0x68, 0x69]),
      ...frame,
      ...scan,
    ]);
    expect([...stripJpegMetadata(jpeg)]).toEqual([
      0xff,
      0xd8,
      ...quant,
      ...frame,
      ...scan,
    ]);
  });

  it("leaves anything it can't parse alone", () => {
    const truncated = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x40, 1]);
    expect(stripJpegMetadata(truncated)).toBe(truncated);
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
    expect(stripJpegMetadata(png)).toBe(png);
  });
});

describe("fitWithin", () => {
  it("scales the longest side down to the limit", () => {
    expect(fitWithin(4000, 3000, 128)).toEqual({ width: 128, height: 96 });
    expect(fitWithin(1080, 1920, 160)).toEqual({ width: 90, height: 160 });
  });

  it("never enlarges a small photo", () => {
    expect(fitWithin(64, 48, 128)).toEqual({ width: 64, height: 48 });
  });
});

describe("parseImageCompression", () => {
  it("clamps and snaps stored values into range", () => {
    expect(
      parseImageCompression({ maxBytes: 99_999, maxDimension: 47 }),
    ).toEqual({ maxBytes: 4096, maxDimension: 48 });
  });

  it("falls back to the defaults for malformed values", () => {
    expect(parseImageCompression(undefined)).toEqual(DEFAULT_IMAGE_COMPRESSION);
    expect(parseImageCompression({ maxBytes: "big" })).toEqual(
      DEFAULT_IMAGE_COMPRESSION,
    );
  });
});

/** A stand-in encoder: 200 bytes of headers plus a share of the pixels. */
const fakeEncoder = () =>
  vi.fn<JpegEncoder>(
    async (width, height, quality) =>
      new Uint8Array(Math.round(200 + width * height * quality * 0.5)),
  );

describe("compressToFit", () => {
  it("uses the top quality when it already fits", async () => {
    const encode = fakeEncoder();
    const out = await compressToFit(
      { width: 40, height: 30 },
      { maxBytes: 4096, maxDimension: 128 },
      encode,
    );
    expect(out).toMatchObject({
      width: 40,
      height: 30,
      quality: MAX_JPEG_QUALITY,
    });
    expect(encode).toHaveBeenCalledTimes(1);
  });

  it("finds the best quality under the byte limit", async () => {
    const out = await compressToFit(
      { width: 1600, height: 1200 },
      { maxBytes: 1024, maxDimension: 128 },
      fakeEncoder(),
    );
    expect(out?.width).toBe(128);
    expect(out?.jpeg.length).toBeLessThanOrEqual(1024);
    expect(out?.quality).toBeGreaterThan(MIN_JPEG_QUALITY);
    // Within one search step of the limit.
    expect(out?.jpeg.length).toBeGreaterThan(900);
  });

  it("scales down when the lowest quality is still too big", async () => {
    const out = await compressToFit(
      { width: 480, height: 480 },
      { maxBytes: 400, maxDimension: 480 },
      fakeEncoder(),
    );
    expect(out?.jpeg.length).toBeLessThanOrEqual(400);
    expect(out?.width).toBeLessThan(480);
    expect(out?.width).toBe(out?.height);
  });

  it("gives up when not even one pixel fits", async () => {
    const out = await compressToFit(
      { width: 10, height: 10 },
      { maxBytes: 100, maxDimension: 128 },
      fakeEncoder(),
    );
    expect(out).toBeUndefined();
  });
});
