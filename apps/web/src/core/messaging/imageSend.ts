import { Protobuf } from "@core/protobuf.ts";
import { type Message, MessageState } from "@core/storage/types.ts";
import { Result } from "better-result";

/**
 * Sending a photo's parts (see imageMessage.ts) one text message at a
 * time. The firmware accepts one text message every two seconds from a
 * client and refuses faster ones (`RATE_LIMIT_EXCEEDED`), so parts leave
 * at least {@link IMAGE_PART_INTERVAL_MS} apart, without waiting for each
 * one's acknowledgement. A part the radio refused for its rate or
 * duty-cycle limit is sent again a few times before it's left Failed.
 */

/** Two seconds between text messages, plus a margin. */
export const IMAGE_PART_INTERVAL_MS = 2_500;
/** How long to hold a part the duty-cycle limit refused. */
export const DUTY_CYCLE_BACKOFF_MS = 30_000;
/** Sends of one part, the first included. */
export const MAX_PART_ATTEMPTS = 3;

const RoutingError = Protobuf.Mesh.Routing_Error;

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Lets one send start per interval, in the order they were scheduled. */
export interface SendGate {
  /**
   * Runs `task` at its turn and resolves with what it returns. When `skip`
   * says so at its turn, resolves undefined at once instead, without
   * holding up the sends after it.
   */
  schedule<T>(
    task: () => Promise<T>,
    skip?: () => boolean,
  ): Promise<T | undefined>;
}

export const createSendGate = ({
  interval = IMAGE_PART_INTERVAL_MS,
  now = Date.now,
  wait = sleep,
}: {
  interval?: number;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
} = {}): SendGate => {
  let tail: Promise<unknown> = Promise.resolve();
  let last = Number.NEGATIVE_INFINITY;
  return {
    schedule(task, skip) {
      const turn = tail.then(async () => {
        if (skip?.()) {
          return false;
        }
        const delay = last + interval - now();
        if (delay > 0) {
          await wait(delay);
          if (skip?.()) {
            return false;
          }
        }
        last = now();
        return true;
      });
      tail = turn;
      return turn.then((go) => (go ? task() : undefined));
    },
  };
};

/**
 * One gate for the app: the firmware's limit is per radio, so photos sent
 * from different conversations share it.
 */
export const imagePartGate: SendGate = createSendGate();

/** How long to wait before sending a refused part again, or undefined. */
export const retryBackoff = (
  message: Pick<Message, "state" | "routingError"> | undefined,
): number | undefined => {
  if (message?.state !== MessageState.Failed) {
    return undefined;
  }
  switch (message.routingError) {
    case RoutingError.RATE_LIMIT_EXCEEDED:
      // The gate spaces it from the parts before it.
      return 0;
    case RoutingError.DUTY_CYCLE_LIMIT:
      return DUTY_CYCLE_BACKOFF_MS;
    default:
      return undefined;
  }
};

export interface PartSender<E> {
  /** Sends part `index` (0-based); Err when nothing was queued. */
  send(text: string, index: number): Promise<Result<number, E>>;
  /** Sends a failed part again (a new packet replaces it). */
  retry(id: number): Promise<Result<number, E>>;
  /** The stored part, for its delivery state once its send settled. */
  getMessage(id: number): Message | undefined;
}

export interface ImageSendResult<E> {
  /** Parts the SDK queued (and so stored), whatever became of them. */
  readonly queued: number;
  /** Parts that went out and weren't left Failed. */
  readonly sent: number;
  readonly failed: number;
  /** Why sending stopped early: a part couldn't be queued at all. */
  readonly error?: E;
}

/**
 * Sends `parts` in order through `gate`. A part the SDK refuses to queue
 * (Err, for example when disconnected) stops the parts after it.
 */
export const sendImageParts = async <E>(
  parts: readonly string[],
  sender: PartSender<E>,
  {
    gate = imagePartGate,
    wait = sleep,
  }: { gate?: SendGate; wait?: (ms: number) => Promise<void> } = {},
): Promise<ImageSendResult<E>> => {
  let stopped = false;
  let error: E | undefined;
  let queued = 0;
  const attempt = (task: () => Promise<Result<number, E>>) =>
    gate.schedule(task, () => stopped);

  const deliver = async (text: string, index: number): Promise<boolean> => {
    let result = await attempt(() => sender.send(text, index));
    for (let tries = 1; ; tries++) {
      if (result === undefined) {
        return false;
      }
      if (Result.isError(result)) {
        if (!stopped) {
          stopped = true;
          error = result.error;
        }
        return false;
      }
      if (tries === 1) {
        queued++;
      }
      const id = result.value;
      const message = sender.getMessage(id);
      const backoff = retryBackoff(message);
      if (backoff === undefined || tries >= MAX_PART_ATTEMPTS) {
        return message?.state !== MessageState.Failed;
      }
      if (backoff > 0) {
        await wait(backoff);
      }
      result = await attempt(() => sender.retry(id));
    }
  };

  const outcomes = await Promise.all(parts.map(deliver));
  const sent = outcomes.filter(Boolean).length;
  return {
    queued,
    sent,
    failed: parts.length - sent,
    ...(error === undefined ? {} : { error }),
  };
};
