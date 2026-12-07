import { type Message, MessageState } from "@core/storage/types.ts";
import { utf8ByteLength } from "@core/utils/textLimit.ts";
import { describe, expect, it } from "vitest";
import type { DeliveryState } from "./deliveryState.ts";
import {
  countImageParts,
  createImageAssembler,
  decodeImagePayload,
  encodeImageParts,
  IMAGE_EXCERPT,
  parseImagePart,
} from "./imageMessage.ts";
import { excerpt, type ThreadMessage } from "./thread.ts";

const ME = 1;
const PEER = 7;
const BASE = new Date(2026, 10, 21, 9, 0, 0).getTime();

/** A stand-in JPEG: the start-of-image marker, then bytes. */
const jpeg = (length: number): Uint8Array => {
  const bytes = new Uint8Array(length).map((_, i) => (i * 37) % 256);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  return bytes;
};

let nextId = 100;
const thread = (
  text: string,
  from: number,
  delivery?: DeliveryState,
): ThreadMessage => {
  const id = nextId++;
  const message: Message = {
    id,
    from,
    to: 0xffffffff,
    channel: 0,
    rxTime: new Date(BASE + id * 1000),
    type: "broadcast",
    text,
    state:
      delivery?.kind === "failed"
        ? MessageState.Failed
        : delivery?.kind === "pending"
          ? MessageState.Pending
          : MessageState.Ack,
  };
  return {
    message,
    outgoing: from === ME,
    reactions: [],
    ...(from === ME ? { delivery: delivery ?? { kind: "delivered" } } : {}),
  };
};

describe("encodeImageParts", () => {
  it("keeps every part within 200 bytes and in order", () => {
    const parts = encodeImageParts({
      jpeg: jpeg(1500),
      caption: "Trailhead, looking north 🏔️",
      imageId: "ab12",
    });
    expect(parts.length).toBeGreaterThan(10);
    parts.forEach((part, i) => {
      expect(utf8ByteLength(part)).toBeLessThanOrEqual(200);
      expect(parseImagePart(part)).toMatchObject({
        imageId: "ab12",
        index: i + 1,
        total: parts.length,
      });
    });
  });

  it("round-trips the photo and caption through the joined parts", () => {
    const photo = jpeg(900);
    const parts = encodeImageParts({
      jpeg: photo,
      caption: "Ça marche",
      imageId: "zz99",
    });
    const data = parts.map((part) => parseImagePart(part)?.data).join("");
    const payload = decodeImagePayload(data);
    expect(payload?.caption).toBe("Ça marche");
    expect(payload?.jpeg).toEqual(photo);
  });

  it("settles the count when the header gains a digit", () => {
    // 9 parts by the one-digit header's room, 10 by the two-digit one.
    const sizes = Array.from({ length: 200 }, (_, i) => 1150 + i);
    for (const size of sizes) {
      const parts = encodeImageParts({
        jpeg: jpeg(size),
        caption: "",
        imageId: "0000",
      });
      expect(parts.every((part) => utf8ByteLength(part) <= 200)).toBe(true);
      expect(countImageParts(size, "")).toBe(parts.length);
    }
  });
});

describe("parseImagePart", () => {
  it.each([
    "hello",
    "IMG1|ab12|0/3|AAAA",
    "IMG1|ab12|4/3|AAAA",
    "IMG1|AB12|1/3|AAAA",
    "IMG1|ab12|1/3|not base64!",
  ])("ignores %j", (text) => {
    expect(parseImagePart(text)).toBeUndefined();
  });

  it("previews a part as a camera", () => {
    expect(excerpt("IMG1|ab12|1/3|AAAA")).toBe(IMAGE_EXCERPT);
  });
});

describe("decodeImagePayload", () => {
  it("rejects data that isn't a JPEG", () => {
    expect(decodeImagePayload(btoa("\u0001\u0000GIF89a"))).toBeUndefined();
    expect(decodeImagePayload("@@@")).toBeUndefined();
  });
});

describe("createImageAssembler", () => {
  const photo = (caption = "") =>
    encodeImageParts({ jpeg: jpeg(500), caption, imageId: "k3x9" });

  it("folds the parts into one bubble at the first part's place", () => {
    const parts = photo("Summit");
    const before = thread("before", PEER);
    const between = thread("between", 9);
    const threads = [
      before,
      thread(parts[0] ?? "", PEER),
      between,
      ...parts.slice(1).map((part) => thread(part, PEER)),
    ];
    const out = createImageAssembler()(threads);
    expect(out).toHaveLength(3);
    expect(out[0]).toBe(before);
    expect(out[2]).toBe(between);
    const image = out[1];
    expect(image?.message.text).toBe("Summit");
    expect(image?.image).toMatchObject({
      received: parts.length,
      total: parts.length,
      bytes: 500,
    });
    expect(image?.image?.src).toMatch(/^data:image\/jpeg;base64,\/9[g-j]/);
  });

  it("shows progress while parts are missing, in any arrival order", () => {
    const parts = photo();
    const late = parts.slice(1, 3).reverse();
    const out = createImageAssembler()(late.map((part) => thread(part, PEER)));
    expect(out).toHaveLength(1);
    expect(out[0]?.image).toMatchObject({ received: 2, total: parts.length });
    expect(out[0]?.image?.src).toBeUndefined();
    expect(out[0]?.message.text).toBe("");
  });

  it("keeps photos from different senders apart", () => {
    const parts = photo();
    const out = createImageAssembler()([
      thread(parts[0] ?? "", PEER),
      thread(parts[0] ?? "", 9),
    ]);
    expect(out).toHaveLength(2);
  });

  it("marks a complete photo that doesn't decode as invalid", () => {
    const out = createImageAssembler()([
      thread("IMG1|ab12|1/2|AQBH", PEER),
      thread("IMG1|ab12|2/2|SUY=", PEER),
    ]);
    expect(out[0]?.image).toMatchObject({ received: 2, invalid: true });
  });

  it("shows my photo failed with the failed parts to retry", () => {
    const parts = photo();
    const threads = parts.map((part, i) =>
      thread(part, ME, i === 1 ? { kind: "failed" } : { kind: "delivered" }),
    );
    const out = createImageAssembler()(threads);
    expect(out[0]?.delivery).toEqual({ kind: "failed" });
    expect(out[0]?.message.state).toBe(MessageState.Failed);
    expect(out[0]?.message.id).toBe(threads[0]?.message.id);
    expect(out[0]?.image?.failedIds).toEqual([threads[1]?.message.id]);
  });

  it("shows my photo sending until every part is out", () => {
    const parts = photo();
    const out = createImageAssembler()([thread(parts[0] ?? "", ME)]);
    expect(out[0]?.delivery).toEqual({ kind: "pending", relayed: false });
  });

  it("prefers a resent part that went through over the failed copy", () => {
    const parts = photo();
    const failed = thread(parts[0] ?? "", ME, { kind: "failed" });
    const rest = parts.slice(1).map((part) => thread(part, ME));
    const resent = thread(parts[0] ?? "", ME);
    const out = createImageAssembler()([failed, ...rest, resent]);
    expect(out).toHaveLength(1);
    expect(out[0]?.delivery).toEqual({ kind: "delivered" });
    expect(out[0]?.image?.src).toBeDefined();
  });

  it("returns the same bubble while its parts are unchanged", () => {
    const parts = photo().map((part) => thread(part, PEER));
    const assemble = createImageAssembler();
    const first = assemble(parts)[0];
    const other = thread("later", 9);
    expect(assemble([...parts, other])[0]).toBe(first);
  });
});
