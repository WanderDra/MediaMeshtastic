import { Protobuf } from "@core/protobuf.ts";
import { type Message, MessageState } from "@core/storage/types.ts";
import { Result } from "better-result";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSendGate,
  DUTY_CYCLE_BACKOFF_MS,
  IMAGE_PART_INTERVAL_MS,
  MAX_PART_ATTEMPTS,
  type PartSender,
  sendImageParts,
} from "./imageSend.ts";

const RoutingError = Protobuf.Mesh.Routing_Error;

/** A radio that records when each part went out and how it settled. */
const fakeRadio = (
  outcome: (text: string, attempt: number) => Partial<Message> = () => ({}),
) => {
  const sent: { text: string; at: number }[] = [];
  const messages = new Map<number, Message>();
  const attempts = new Map<string, number>();
  let nextId = 1;
  const queue = (text: string): Result<number, string> => {
    const id = nextId++;
    const attempt = (attempts.get(text) ?? 0) + 1;
    attempts.set(text, attempt);
    sent.push({ text, at: Date.now() });
    messages.set(id, {
      id,
      from: 1,
      to: 0xffffffff,
      channel: 0,
      rxTime: new Date(),
      type: "broadcast",
      text,
      state: MessageState.Ack,
      ...outcome(text, attempt),
    });
    return Result.ok(id);
  };
  const sender: PartSender<string> = {
    send: async (text) => queue(text),
    retry: async (id) => queue(messages.get(id)?.text ?? ""),
    getMessage: (id) => messages.get(id),
  };
  return { sender, sent };
};

describe("sendImageParts", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the parts in order, an interval apart", async () => {
    const { sender, sent } = fakeRadio();
    const done = sendImageParts(["a", "b", "c"], sender, {
      gate: createSendGate(),
    });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({ queued: 3, sent: 3, failed: 0 });
    expect(sent.map((s) => s.text)).toEqual(["a", "b", "c"]);
    const gaps = sent.slice(1).map((s, i) => s.at - (sent[i]?.at ?? 0));
    expect(gaps).toEqual([IMAGE_PART_INTERVAL_MS, IMAGE_PART_INTERVAL_MS]);
  });

  it("sends a rate-limited part again after the rest", async () => {
    const { sender, sent } = fakeRadio((text, attempt) =>
      text === "a" && attempt === 1
        ? {
            state: MessageState.Failed,
            routingError: RoutingError.RATE_LIMIT_EXCEEDED,
          }
        : {},
    );
    const done = sendImageParts(["a", "b"], sender, {
      gate: createSendGate(),
    });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({ queued: 2, sent: 2, failed: 0 });
    expect(sent.map((s) => s.text)).toEqual(["a", "b", "a"]);
  });

  it("holds a part the duty-cycle limit refused", async () => {
    const { sender, sent } = fakeRadio((_, attempt) =>
      attempt === 1
        ? {
            state: MessageState.Failed,
            routingError: RoutingError.DUTY_CYCLE_LIMIT,
          }
        : {},
    );
    const done = sendImageParts(["a"], sender, { gate: createSendGate() });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({ queued: 1, sent: 1, failed: 0 });
    expect((sent[1]?.at ?? 0) - (sent[0]?.at ?? 0)).toBe(DUTY_CYCLE_BACKOFF_MS);
  });

  it("gives up on a part after the last attempt", async () => {
    const { sender, sent } = fakeRadio(() => ({
      state: MessageState.Failed,
      routingError: RoutingError.RATE_LIMIT_EXCEEDED,
    }));
    const done = sendImageParts(["a"], sender, { gate: createSendGate() });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({ queued: 1, sent: 0, failed: 1 });
    expect(sent).toHaveLength(MAX_PART_ATTEMPTS);
  });

  it("doesn't resend a part that failed for another reason", async () => {
    const { sender, sent } = fakeRadio(() => ({
      state: MessageState.Failed,
      routingError: RoutingError.MAX_RETRANSMIT,
    }));
    const done = sendImageParts(["a"], sender, { gate: createSendGate() });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({ queued: 1, sent: 0, failed: 1 });
    expect(sent).toHaveLength(1);
  });

  it("stops the remaining parts when one can't be queued", async () => {
    const { sender, sent } = fakeRadio();
    const send = sender.send;
    sender.send = async (text, index) =>
      index === 1 ? Result.err("not-connected") : send(text, index);
    const done = sendImageParts(["a", "b", "c"], sender, {
      gate: createSendGate(),
    });
    await vi.runAllTimersAsync();
    expect(await done).toEqual({
      queued: 1,
      sent: 1,
      failed: 2,
      error: "not-connected",
    });
    expect(sent.map((s) => s.text)).toEqual(["a"]);
  });

  it("gives up within one interval, not one per remaining part", async () => {
    const { sender } = fakeRadio();
    sender.send = async () => Result.err("not-connected");
    const start = Date.now();
    let finishedAt = 0;
    const done = sendImageParts(["a", "b", "c", "d", "e"], sender, {
      gate: createSendGate(),
    }).then((result) => {
      finishedAt = Date.now();
      return result;
    });
    await vi.runAllTimersAsync();
    expect((await done).queued).toBe(0);
    // The next part's turn had begun before the first refusal came back.
    expect(finishedAt - start).toBe(IMAGE_PART_INTERVAL_MS);
  });
});
