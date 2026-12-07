import { IconButton } from "@components/UI/IconButton.tsx";
import { Spinner } from "@components/UI/Spinner.tsx";
import { cn } from "@core/utils/cn.ts";
import { ImageIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { imageStats } from "./imageStats.ts";
import type { CompressedImageState } from "./useCompressedImage.ts";

export interface ImageAttachmentProps {
  state: CompressedImageState;
  /** The message text, sent with the photo; it counts toward its parts. */
  caption: string;
  onOpenSettings: () => void;
  onRemove: () => void;
}

/**
 * Strip above the composer while a photo is attached: the compressed
 * photo as it will be sent, its size and how many messages it takes, and
 * buttons for the compression settings and to take it off.
 */
export const ImageAttachment = ({
  state,
  caption,
  onOpenSettings,
  onRemove,
}: ImageAttachmentProps) => {
  const { t, i18n } = useTranslation("messages");
  const shown =
    state.status === "ready"
      ? state.image
      : state.status === "working"
        ? state.previous
        : undefined;
  const stats = shown ? imageStats(shown, caption, i18n.language) : undefined;
  const problem = state.status === "error" || state.status === "tooLarge";
  const detail =
    state.status === "error"
      ? t("image.unreadable")
      : state.status === "tooLarge"
        ? t("image.tooLarge")
        : stats
          ? t("image.summary", {
              size: stats.size,
              width: stats.width,
              height: stats.height,
              count: stats.parts,
            })
          : t("image.compressing");

  return (
    <div className="flex items-center gap-3 rounded-control border-l-[3px] border-accent bg-inset py-2 pr-2 pl-3">
      <div className="relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-md bg-raised">
        {shown ? (
          <img
            src={shown.src}
            alt={t("image.previewAlt")}
            className="size-full object-cover"
          />
        ) : (
          <ImageIcon aria-hidden="true" className="size-5 text-muted" />
        )}
        {state.status === "working" ? (
          <Spinner
            size="sm"
            aria-hidden="true"
            className="absolute inset-0 bg-inset/70 text-primary"
          />
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-px" aria-live="polite">
        <span className="text-body font-semibold text-primary">
          {t("image.attached")}
        </span>
        <span
          className={cn(
            "text-help",
            problem ? "text-danger" : "truncate text-secondary",
          )}
        >
          {detail}
        </span>
      </div>
      {state.status === "error" ? null : (
        <IconButton
          aria-label={t("image.settings")}
          title={t("image.settings")}
          size="sm"
          icon={<SlidersHorizontalIcon className="size-4" />}
          onClick={onOpenSettings}
        />
      )}
      <IconButton
        aria-label={t("image.remove")}
        title={t("image.remove")}
        size="sm"
        icon={<XIcon className="size-4" />}
        onClick={onRemove}
      />
    </div>
  );
};
