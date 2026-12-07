import { base64Encode } from "@core/storage/types.ts";
import {
  type CompressedImage,
  compressToFit,
  type ImageCompressionSettings,
  type ImageSource,
  loadImageSource,
} from "@core/messaging/imageCompression.ts";
import { useEffect, useMemo, useState } from "react";

export type ImageSourceState =
  | { readonly status: "none" }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly source: ImageSource }
  /** The file isn't an image the browser can open. */
  | { readonly status: "error" };

/** Sources already freed: a file attached again needs decoding anew. */
const closedSources = new WeakSet<ImageSource>();

/** The picked photo, decoded once; freed when it changes or unmounts. */
export const useImageSource = (file: File | undefined): ImageSourceState => {
  const [loaded, setLoaded] = useState<
    { readonly file: File; readonly source?: ImageSource } | undefined
  >(undefined);

  useEffect(() => {
    if (!file) {
      return;
    }
    let live = true;
    let held: ImageSource | undefined;
    loadImageSource(file).then(
      (source) => {
        if (!live) {
          source.close();
          return;
        }
        held = source;
        setLoaded({ file, source });
      },
      () => {
        if (live) {
          setLoaded({ file });
        }
      },
    );
    return () => {
      live = false;
      if (held) {
        held.close();
        closedSources.add(held);
      }
    };
  }, [file]);

  if (!file) {
    return { status: "none" };
  }
  if (
    loaded?.file !== file ||
    (loaded.source !== undefined && closedSources.has(loaded.source))
  ) {
    return { status: "loading" };
  }
  return loaded.source
    ? { status: "ready", source: loaded.source }
    : { status: "error" };
};

/** A compressed photo, with a `data:` URL to show it. */
export interface CompressedPreview extends CompressedImage {
  readonly src: string;
}

export type CompressedImageState =
  | { readonly status: "none" }
  /** Compressing; `previous` is the last result for the same photo. */
  | { readonly status: "working"; readonly previous?: CompressedPreview }
  | { readonly status: "ready"; readonly image: CompressedPreview }
  /** Not even a tiny version fits in the size limit. */
  | { readonly status: "tooLarge" }
  | { readonly status: "error" };

interface Outcome {
  readonly source: ImageSource;
  readonly maxBytes: number;
  readonly maxDimension: number;
  readonly image?: CompressedPreview;
  readonly failed?: boolean;
}

const toPreview = (image: CompressedImage): CompressedPreview => ({
  ...image,
  src: `data:image/jpeg;base64,${base64Encode(image.jpeg)}`,
});

/**
 * The photo compressed to `settings`, again whenever they change; while it
 * works, the previous result stays available so a preview doesn't flash.
 */
export const useCompressedImage = (
  state: ImageSourceState,
  settings: ImageCompressionSettings,
): CompressedImageState => {
  const source = state.status === "ready" ? state.source : undefined;
  const { maxBytes, maxDimension } = settings;
  const [outcome, setOutcome] = useState<Outcome | undefined>(undefined);

  useEffect(() => {
    if (!source) {
      return;
    }
    let live = true;
    compressToFit(source, { maxBytes, maxDimension }, source.encode).then(
      (image) => {
        if (live) {
          setOutcome({
            source,
            maxBytes,
            maxDimension,
            ...(image ? { image: toPreview(image) } : {}),
          });
        }
      },
      () => {
        if (live) {
          setOutcome({ source, maxBytes, maxDimension, failed: true });
        }
      },
    );
    return () => {
      live = false;
    };
  }, [source, maxBytes, maxDimension]);

  return useMemo<CompressedImageState>(() => {
    if (state.status === "none") {
      return { status: "none" };
    }
    if (state.status === "error") {
      return { status: "error" };
    }
    if (!source || outcome?.source !== source) {
      return { status: "working" };
    }
    if (
      outcome.maxBytes !== maxBytes ||
      outcome.maxDimension !== maxDimension
    ) {
      return outcome.image
        ? { status: "working", previous: outcome.image }
        : { status: "working" };
    }
    if (outcome.failed) {
      return { status: "error" };
    }
    return outcome.image
      ? { status: "ready", image: outcome.image }
      : { status: "tooLarge" };
  }, [state.status, source, outcome, maxBytes, maxDimension]);
};
