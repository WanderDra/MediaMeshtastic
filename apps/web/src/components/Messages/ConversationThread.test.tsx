import { SendTextError } from "@core/kmp/chat.ts";
import { DEFAULT_IMAGE_COMPRESSION } from "@core/messaging/imageCompression.ts";
import { encodeImageParts } from "@core/messaging/imageMessage.ts";
import type { ThreadMessage } from "@core/messaging/thread.ts";
import { type Message, MessageState } from "@core/storage/types.ts";
import { useAppStore } from "@core/stores";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Result } from "better-result";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConversationThread } from "./ConversationThread.tsx";

const env = vi.hoisted(() => ({
  messages: new Array<ThreadMessage>(),
  sendText: vi.fn(),
  retry: vi.fn(),
  toast: vi.fn(),
}));

vi.mock("@core/kmp/hooks", async () => {
  const { useState } = await import("react");
  return {
    useThread: () => ({
      messages: env.messages,
      loadOlder: () => Promise.resolve([]),
    }),
    useDraft: () => {
      const [text, setText] = useState("");
      return { text, setText, clear: () => setText("") };
    },
    useMessagingActions: () => ({
      sendText: env.sendText,
      retry: env.retry,
      getMessage: () => undefined,
      toggleReaction: vi.fn(() => Promise.resolve(Result.ok({}))),
    }),
  };
});

// The browser's image decoder: a "photo" that compresses to 300 bytes, and
// like a real one can't be used once freed.
vi.mock("@core/messaging/imageCompression.ts", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@core/messaging/imageCompression.ts")
  >()),
  loadImageSource: vi.fn(async () => {
    let closed = false;
    return {
      width: 640,
      height: 480,
      encode: async () => {
        if (closed) throw new Error("The image was freed");
        return fakeJpeg(300);
      },
      close: () => {
        closed = true;
      },
    };
  }),
}));

function fakeJpeg(length: number): Uint8Array {
  const bytes = new Uint8Array(length).fill(7);
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  return bytes;
}

// Photo parts go out back to back: the pacing has tests of its own.
vi.mock("@core/messaging/imageSend.ts", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@core/messaging/imageSend.ts")>();
  return { ...actual, imagePartGate: actual.createSendGate({ interval: 0 }) };
});

vi.mock("@core/hooks/useToast.ts", () => ({
  useToast: () => ({ toast: env.toast }),
}));

const incoming: Message = {
  id: 10,
  from: 7,
  to: 1,
  channel: 0,
  rxTime: new Date(2026, 10, 21, 9, 0),
  type: "direct",
  text: "Antenna is up",
  state: MessageState.Ack,
};

const renderThread = (
  relayLabel?: (relayNode: number | undefined) => string | undefined,
) =>
  render(
    <ConversationThread
      conversation={{ kind: "direct", peer: 7 }}
      title="COULLS_BASE"
      hint=""
      destination={7}
      channel={0}
      connected
      traceroutes={[]}
      sender={(nodeNum) => ({ nodeNum, name: "COULLS_BASE", initials: "CB" })}
      nameOf={() => "COULLS_BASE"}
      {...(relayLabel ? { relayLabel } : {})}
      myNodeNum={1}
      muted={false}
      touch={false}
      confirmClear={false}
      onConfirmClearChange={vi.fn()}
      onClear={vi.fn()}
    />,
  );

const fail = () =>
  Promise.resolve(Result.err(new SendTextError("not-connected")));

beforeEach(() => {
  env.messages = [{ message: incoming, outgoing: false, reactions: [] }];
  env.sendText.mockReset();
  env.retry.mockReset();
  env.toast.mockReset();
});

describe("ConversationThread sending", () => {
  it("sends with the reply target and clears the composer", async () => {
    const user = userEvent.setup();
    env.sendText.mockResolvedValue(Result.ok(99));
    renderThread();
    // The list's one actions bar opens on a message (here: its smiley).
    fireEvent.click(screen.getByRole("button", { name: /^React or reply/ }));
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    expect(screen.getByText("Replying to COULLS_BASE")).toBeInTheDocument();
    const field = screen.getByLabelText("Message COULLS_BASE");
    await user.type(field, "On my way{Enter}");
    expect(env.sendText).toHaveBeenCalledWith({
      text: "On my way",
      destination: 7,
      channel: 0,
      replyId: 10,
    });
    expect(field).toHaveValue("");
    expect(screen.queryByText("Replying to COULLS_BASE")).toBeNull();
  });

  it("restores the text and reply target when sending fails", async () => {
    const user = userEvent.setup();
    env.sendText.mockImplementation(fail);
    renderThread();
    // The list's one actions bar opens on a message (here: its smiley).
    fireEvent.click(screen.getByRole("button", { name: /^React or reply/ }));
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));
    const field = screen.getByLabelText("Message COULLS_BASE");
    await user.type(field, "On my way{Enter}");
    await act(() => Promise.resolve());
    expect(field).toHaveValue("On my way");
    expect(screen.getByText("Replying to COULLS_BASE")).toBeInTheDocument();
    expect(env.toast).toHaveBeenCalledWith({ title: "Message not sent" });
  });

  it("doesn't overwrite newer typing with the failed text", async () => {
    const user = userEvent.setup();
    let reject: () => void = () => {};
    env.sendText.mockImplementation(
      () =>
        new Promise((resolve) => {
          reject = () =>
            resolve(Result.err(new SendTextError("not-connected")));
        }),
    );
    renderThread();
    const field = screen.getByLabelText("Message COULLS_BASE");
    await user.type(field, "first{Enter}");
    await user.type(field, "second");
    await act(async () => reject());
    expect(field).toHaveValue("second");
    expect(env.toast).toHaveBeenCalled();
  });
});

describe("ConversationThread photos", () => {
  const photoParts = (caption: string) =>
    encodeImageParts({ jpeg: fakeJpeg(400), caption, imageId: "k3x9" });
  const received = (text: string, id: number): ThreadMessage => ({
    message: { ...incoming, id, text },
    outgoing: false,
    reactions: [],
  });

  it("shows a received photo's parts as one photo with its caption", () => {
    const parts = photoParts("Summit at dawn");
    env.messages = parts.map((part, i) => received(part, 20 + i));
    renderThread();
    expect(
      screen.getByRole("img", { name: "Photo from COULLS_BASE" }),
    ).toHaveAttribute("src", expect.stringMatching(/^data:image\/jpeg/));
    expect(screen.getByText("Summit at dawn")).toBeInTheDocument();
    expect(screen.queryByText(/^IMG1\|/)).toBeNull();
  });

  it("shows how much of a photo has arrived", () => {
    const parts = photoParts("");
    env.messages = [received(parts[0] ?? "", 20)];
    renderThread();
    expect(screen.getByText("Receiving photo")).toBeInTheDocument();
    expect(
      screen.getByText(`1 of ${parts.length} parts`, { selector: "span" }),
    ).toBeInTheDocument();
  });

  it("attaches, adjusts and sends a photo with its caption", async () => {
    const user = userEvent.setup();
    env.sendText.mockResolvedValue(Result.ok(99));
    const { container } = renderThread();
    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("No file input");
    await user.upload(
      input,
      new File(["photo"], "summit.png", { type: "image/png" }),
    );
    // 300 bytes of JPEG and the caption take 3 messages.
    expect(await screen.findByText(/300 byte · 128 × 96 px/)).toHaveTextContent(
      "3 messages",
    );

    await user.click(
      screen.getByRole("button", { name: "Photo compression settings" }),
    );
    const dialog = await screen.findByRole("dialog");
    expect(await within(dialog).findByText(/quality 92%/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(useAppStore.getState().imageCompression).toEqual(
      DEFAULT_IMAGE_COMPRESSION,
    );

    const field = screen.getByLabelText("Message COULLS_BASE");
    await user.type(field, "Summit{Enter}");
    await waitFor(() => expect(env.sendText).toHaveBeenCalledTimes(3));
    const sent = env.sendText.mock.calls.map(([input]) => input);
    sent.forEach((input, i) => {
      expect(input).toMatchObject({ destination: 7, channel: 0 });
      expect(input.text).toMatch(
        new RegExp(`^IMG1\\|[0-9a-z]{4}\\|${i + 1}/3\\|`),
      );
      expect(input.replyId).toBeUndefined();
    });
    expect(field).toHaveValue("");
    expect(screen.queryByText(/300 byte/)).toBeNull();
  });

  it("gives the photo and caption back when nothing could be sent", async () => {
    const user = userEvent.setup();
    env.sendText.mockImplementation(fail);
    const { container } = renderThread();
    const input = container.querySelector('input[type="file"]');
    if (!(input instanceof HTMLInputElement)) throw new Error("No file input");
    await user.upload(
      input,
      new File(["photo"], "summit.png", { type: "image/png" }),
    );
    await screen.findByText(/300 byte/);
    const field = screen.getByLabelText("Message COULLS_BASE");
    await user.type(field, "Summit{Enter}");
    // Back, and compressed again from a freshly decoded copy.
    expect(await screen.findByText(/300 byte/)).toBeInTheDocument();
    expect(field).toHaveValue("Summit");
    expect(env.sendText.mock.calls[0]?.[0].text).toMatch(/^IMG1\|.{4}\|1\//);
    expect(env.toast).toHaveBeenCalledWith({ title: "Photo not sent" });
  });
});

describe("ConversationThread delivery details", () => {
  it("resends through retry and reports a failure", async () => {
    const user = userEvent.setup();
    env.retry.mockImplementation(fail);
    env.messages = [
      {
        message: {
          ...incoming,
          id: 11,
          from: 1,
          to: 7,
          state: MessageState.Failed,
        },
        outgoing: true,
        reactions: [],
        delivery: { kind: "failed" },
      },
    ];
    renderThread();
    await user.click(screen.getByRole("button", { name: /Not delivered/ }));
    await user.click(screen.getByRole("button", { name: "Resend" }));
    await act(() => Promise.resolve());
    expect(env.retry).toHaveBeenCalledWith(11);
    expect(env.toast).toHaveBeenCalledWith({ title: "Couldn't send again" });
  });

  it("names the node that relayed a received message", async () => {
    const user = userEvent.setup();
    env.messages = [
      {
        message: { ...incoming, relayNode: 0x5a, hopsAway: 2 },
        outgoing: false,
        reactions: [],
      },
    ];
    const relayLabel = vi.fn((relay: number | undefined) =>
      relay === 0x5a ? "Ridge (0x5A)" : undefined,
    );
    renderThread(relayLabel);
    fireEvent.click(screen.getByRole("button", { name: /^React or reply/ }));
    await user.click(screen.getByRole("button", { name: "More actions" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "Delivery details" }),
    );
    expect(await screen.findByRole("dialog")).toHaveTextContent(
      "Relayed by Ridge (0x5A)",
    );
    expect(relayLabel).toHaveBeenCalledWith(0x5a);
  });
});
