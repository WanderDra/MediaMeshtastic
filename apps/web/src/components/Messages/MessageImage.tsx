import { ProgressBar } from "@components/UI/ProgressBar.tsx";
import type { ImageView } from "@core/messaging/imageMessage.ts";
import { ImageIcon, ImageOffIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

export interface MessageImageProps {
  image: ImageView;
  /** Mine: its parts are being sent, not received. */
  outgoing: boolean;
  /** Who sent it, for the image's description. */
  senderName?: string;
}

const frameClass =
  "flex w-60 max-w-full items-center gap-3 rounded-md bg-inset px-3 py-2.5";

/**
 * A photo in a bubble: the image once every part is in; until then which
 * parts are in, as they arrive (or leave, for mine).
 */
export const MessageImage = ({
  image,
  outgoing,
  senderName,
}: MessageImageProps) => {
  const { t } = useTranslation("messages");
  if (image.src) {
    return (
      <img
        src={image.src}
        alt={
          senderName ? t("image.altFrom", { name: senderName }) : t("image.alt")
        }
        className="block h-auto w-60 max-w-full rounded-md bg-inset"
      />
    );
  }
  if (image.invalid) {
    return (
      <div className={frameClass}>
        <ImageOffIcon
          aria-hidden="true"
          className="size-5 shrink-0 text-muted"
        />
        <span className="text-help text-secondary">{t("image.invalid")}</span>
      </div>
    );
  }
  const progress = t("image.progress", {
    received: image.received,
    total: image.total,
  });
  return (
    <div className={frameClass}>
      <ImageIcon aria-hidden="true" className="size-5 shrink-0 text-muted" />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <span className="text-help text-primary">
          {outgoing ? t("image.sending") : t("image.receiving")}
        </span>
        <ProgressBar
          value={(image.received / image.total) * 100}
          label={progress}
        />
        <span className="text-meta text-secondary">{progress}</span>
      </div>
    </div>
  );
};
