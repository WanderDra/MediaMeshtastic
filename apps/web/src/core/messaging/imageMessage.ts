import {
  base64Decode,
  base64Encode,
  type Message,
} from "@core/storage/types.ts";
import { utf8ByteLength } from "@core/utils/textLimit.ts";
import { CHAT_TEXT_LIMIT } from "./composer.ts";
import type { DeliveryState } from "./deliveryState.ts";
import type { ThreadMessage } from "./thread.ts";

/**
 * Photos over the mesh. A text message carries at most 200 UTF-8 bytes
 * (`CHAT_TEXT_LIMIT`), so a photo travels as several ordinary text
 * messages ("parts"), each within that limit:
 *
 *     IMG1|<id>|<n>/<total>|<base64>
 *
 * `id` is 4 random base-36 characters naming the photo (unique per
 * sender), `n` counts from 1, and the base64 of every part, joined in
 * order, is the payload: a version byte (1), the caption's UTF-8 length
 * (0–255), the caption, then the JPEG. Clients that don't know the format
 * show the parts as text.
 */

export const IMAGE_PART_PREFIX = "IMG1|";
export const IMAGE_PAYLOAD_VERSION = 1;
/** Most parts one photo may take; the compression limits stay under it. */
export const MAX_IMAGE_PARTS = 40;
/** What a part previews as (sidebar, reply quotes) without its photo. */
export const IMAGE_EXCERPT = "📷";

const PART_PATTERN =
  /^IMG1\|([0-9a-z]{4})\|(\d{1,2})\/(\d{1,2})\|([A-Za-z0-9+/]+={0,2})$/;
const ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz";
const JPEG_SOI = [0xff, 0xd8] as const;

export interface ImagePart {
  readonly imageId: string;
  /** 1-based. */
  readonly index: number;
  readonly total: number;
  readonly data: string;
}

export const parseImagePart = (text: string): ImagePart | undefined => {
  if (!text.startsWith(IMAGE_PART_PREFIX)) {
    return undefined;
  }
  const match = PART_PATTERN.exec(text);
  if (!match) {
    return undefined;
  }
  const index = Number(match[2]);
  const total = Number(match[3]);
  if (index < 1 || total < 1 || index > total) {
    return undefined;
  }
  return {
    imageId: match[1] ?? "",
    index,
    total,
    data: match[4] ?? "",
  };
};

export const isImagePart = (text: string): boolean =>
  parseImagePart(text) !== undefined;

/** A fresh photo id. */
export const newImageId = (): string => {
  const random = crypto.getRandomValues(new Uint8Array(4));
  return [...random].map((byte) => ID_ALPHABET[byte % 36]).join("");
};

const partHeader = (imageId: string, index: number, total: number): string =>
  `${IMAGE_PART_PREFIX}${imageId}|${index}/${total}|`;

export interface ImageMessageInput {
  readonly jpeg: Uint8Array;
  /** Sent with the photo; at most 255 UTF-8 bytes. */
  readonly caption: string;
  readonly imageId: string;
  /** Bytes per part; defaults to the chat text limit. */
  readonly partLimit?: number;
}

/** The base64 payload the parts carry between them. */
const encodePayload = (jpeg: Uint8Array, caption: string): string => {
  const captionBytes = new TextEncoder().encode(caption);
  if (captionBytes.length > 255) {
    throw new RangeError("Caption is longer than 255 bytes");
  }
  const payload = new Uint8Array(2 + captionBytes.length + jpeg.length);
  payload[0] = IMAGE_PAYLOAD_VERSION;
  payload[1] = captionBytes.length;
  payload.set(captionBytes, 2);
  payload.set(jpeg, 2 + captionBytes.length);
  return base64Encode(payload);
};

/**
 * Splits a photo and its caption into the text messages that carry it, in
 * order, each within `partLimit` bytes.
 */
export const encodeImageParts = (input: ImageMessageInput): string[] => {
  const data = encodePayload(input.jpeg, input.caption);
  const limit = input.partLimit ?? CHAT_TEXT_LIMIT.max;
  // The header grows with the part count's digits, which shrinks the room
  // for data: settle on a count that holds.
  let total = 1;
  let room = 0;
  for (let attempt = 0; attempt < 8; attempt++) {
    room = limit - partHeader(input.imageId, total, total).length;
    if (room <= 0) {
      throw new RangeError("Part limit leaves no room for data");
    }
    const needed = Math.ceil(data.length / room);
    if (needed <= total) {
      break;
    }
    total = needed;
  }
  const parts: string[] = [];
  for (let index = 1; index <= total; index++) {
    const slice = data.slice((index - 1) * room, index * room);
    parts.push(`${partHeader(input.imageId, index, total)}${slice}`);
  }
  return parts;
};

/** How many parts a JPEG of `jpegBytes` takes with `caption`. */
export const countImageParts = (jpegBytes: number, caption: string): number => {
  const payload = 2 + utf8ByteLength(caption) + jpegBytes;
  const data = Math.ceil(payload / 3) * 4;
  let total = 1;
  for (let attempt = 0; attempt < 8; attempt++) {
    const room = CHAT_TEXT_LIMIT.max - partHeader("0000", total, total).length;
    const needed = Math.ceil(data / room);
    if (needed <= total) {
      break;
    }
    total = needed;
  }
  return total;
};

export interface ImagePayload {
  readonly caption: string;
  readonly jpeg: Uint8Array;
}

/** The photo and caption the joined parts carry, or undefined if corrupt. */
export const decodeImagePayload = (data: string): ImagePayload | undefined => {
  let bytes: Uint8Array;
  try {
    bytes = base64Decode(data);
  } catch {
    return undefined;
  }
  if (bytes[0] !== IMAGE_PAYLOAD_VERSION || bytes.length < 2) {
    return undefined;
  }
  const start = 2 + (bytes[1] ?? 0);
  const jpeg = bytes.subarray(start);
  if (jpeg[0] !== JPEG_SOI[0] || jpeg[1] !== JPEG_SOI[1]) {
    return undefined;
  }
  try {
    const caption = new TextDecoder("utf-8", { fatal: true }).decode(
      bytes.subarray(2, start),
    );
    return { caption, jpeg };
  } catch {
    return undefined;
  }
};

/** A photo's one-line preview: the camera, then the caption if any. */
export const imagePreviewText = (caption: string): string =>
  caption.trim() ? `${IMAGE_EXCERPT} ${caption.trim()}` : IMAGE_EXCERPT;

/** A photo bubble's state, from the parts held so far. */
export interface ImageView {
  readonly imageId: string;
  /** Parts held (sent, for my own photo). */
  readonly received: number;
  readonly total: number;
  /** `data:` URL of the JPEG, once every part is in and it decodes. */
  readonly src?: string;
  /** Size of the JPEG in bytes, once complete. */
  readonly bytes?: number;
  /** Every part is in, but together they aren't a photo. */
  readonly invalid?: boolean;
  /** My parts that failed; Retry sends these again. */
  readonly failedIds: readonly number[];
}

interface HeldPart {
  readonly thread: ThreadMessage;
  readonly data: string;
}

interface ImageGroup {
  readonly imageId: string;
  readonly total: number;
  readonly parts: Map<number, HeldPart>;
}

const isFailed = (thread: ThreadMessage): boolean =>
  thread.delivery?.kind === "failed";

/**
 * `message` with the delivery fields (state, failure reason, acks, proof)
 * of `source`: the photo's bubble shows how its parts are doing.
 */
const withDeliveryOf = (message: Message, source: Message): Message => {
  if (message === source) {
    return message;
  }
  const {
    routingError: _routingError,
    ackProof: _ackProof,
    relays: _relays,
    ...rest
  } = message;
  return {
    ...rest,
    state: source.state,
    ...(source.routingError === undefined
      ? {}
      : { routingError: source.routingError }),
    ...(source.ackProof === undefined ? {} : { ackProof: source.ackProof }),
    ...(source.relays === undefined ? {} : { relays: source.relays }),
  };
};

const SENDING: DeliveryState = { kind: "pending", relayed: false };

/**
 * The part whose delivery a photo of mine shows: a failed one, else one
 * still pending, else the one heard by the fewest nodes.
 */
const deliveryPart = (
  parts: readonly ThreadMessage[],
): ThreadMessage | undefined =>
  parts.find(isFailed) ??
  parts.find((p) => p.delivery?.kind === "pending") ??
  parts.reduce<ThreadMessage | undefined>((least, p) => {
    if (p.delivery?.kind !== "heardBy") {
      return least;
    }
    return least?.delivery?.kind === "heardBy" &&
      least.delivery.count <= p.delivery.count
      ? least
      : p;
  }, undefined);

const mergeImage = (group: ImageGroup): ThreadMessage => {
  const held = [...group.parts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, part]) => part);
  const parts = held.map((part) => part.thread);
  // The first part anchors replies and reactions; any part stands in
  // until it arrives.
  const base = group.parts.get(1)?.thread ?? parts[0];
  if (!base) {
    throw new Error("An image group always holds a part");
  }
  const received = parts.length;
  const complete = received === group.total;
  const payload = complete
    ? decodeImagePayload(held.map((part) => part.data).join(""))
    : undefined;

  let delivery = base.delivery;
  let deliverySource = base.message;
  if (base.outgoing) {
    const source = deliveryPart(parts);
    if (source && (source.delivery?.kind !== "heardBy" || complete)) {
      delivery = source.delivery;
      deliverySource = source.message;
    } else if (!complete) {
      delivery = SENDING;
    }
  }

  const image: ImageView = {
    imageId: group.imageId,
    received,
    total: group.total,
    ...(payload
      ? {
          src: `data:image/jpeg;base64,${base64Encode(payload.jpeg)}`,
          bytes: payload.jpeg.length,
        }
      : {}),
    ...(complete && !payload ? { invalid: true } : {}),
    failedIds: base.outgoing
      ? parts.filter(isFailed).map((part) => part.message.id)
      : [],
  };
  return {
    ...base,
    message: {
      ...withDeliveryOf(base.message, deliverySource),
      text: payload?.caption ?? "",
    },
    ...(delivery ? { delivery } : {}),
    image,
  };
};

const sameParts = (
  a: readonly ThreadMessage[],
  b: readonly ThreadMessage[],
): boolean => a.length === b.length && a.every((item, i) => item === b[i]);

export type ImageAssembler = (threads: ThreadMessage[]) => ThreadMessage[];

/**
 * Folds the parts of each photo into one bubble, at the place of its
 * earliest part held, with the photo once every part is in. Parts are
 * matched by sender and photo id, so a part sent again (new packet id)
 * slots back in; a part that went through wins over a failed copy.
 * Remembers each photo: unchanged parts give back the same bubble, so it
 * isn't decoded or re-rendered again.
 */
export const createImageAssembler = (): ImageAssembler => {
  let cache = new Map<
    string,
    { readonly parts: readonly ThreadMessage[]; readonly value: ThreadMessage }
  >();
  return (threads) => {
    const groups = new Map<string, ImageGroup>();
    const slots: (ThreadMessage | string)[] = [];
    for (const thread of threads) {
      const part = parseImagePart(thread.message.text);
      if (!part) {
        slots.push(thread);
        continue;
      }
      const key = `${thread.message.from}:${part.imageId}`;
      let group = groups.get(key);
      if (!group) {
        group = { imageId: part.imageId, total: part.total, parts: new Map() };
        groups.set(key, group);
        slots.push(key);
      }
      if (part.total !== group.total) {
        continue;
      }
      const held = group.parts.get(part.index);
      if (!held || (isFailed(held.thread) && !isFailed(thread))) {
        group.parts.set(part.index, { thread, data: part.data });
      }
    }
    if (groups.size === 0) {
      cache = new Map();
      return threads;
    }
    const next = new Map<
      string,
      {
        readonly parts: readonly ThreadMessage[];
        readonly value: ThreadMessage;
      }
    >();
    const out = slots.map((slot) => {
      if (typeof slot !== "string") {
        return slot;
      }
      const group = groups.get(slot);
      if (!group) {
        throw new Error("Every image slot has a group");
      }
      const parts = [...group.parts.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, part]) => part.thread);
      const hit = cache.get(slot);
      const value =
        hit && sameParts(hit.parts, parts) ? hit.value : mergeImage(group);
      next.set(slot, { parts, value });
      return value;
    });
    cache = next;
    return out;
  };
};
