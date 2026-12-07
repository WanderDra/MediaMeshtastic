import { Button } from "@components/UI/Button.tsx";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@components/UI/Dialog.tsx";
import { Slider } from "@components/UI/Slider.tsx";
import { Spinner } from "@components/UI/Spinner.tsx";
import {
  DEFAULT_IMAGE_COMPRESSION,
  IMAGE_MAX_BYTES_RANGE,
  IMAGE_MAX_DIMENSION_RANGE,
  type ImageCompressionSettings,
  type NumberRange,
} from "@core/messaging/imageCompression.ts";
import { ImageIcon } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { formatBytes, imageStats } from "./imageStats.ts";
import {
  type ImageSourceState,
  useCompressedImage,
} from "./useCompressedImage.ts";

export interface ImageCompressionDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The attached photo, previewed as each setting would send it. */
  source: ImageSourceState;
  /** The message text going with it; it counts toward the parts. */
  caption: string;
  settings: ImageCompressionSettings;
  onSave: (settings: ImageCompressionSettings) => void;
}

/**
 * The compression settings for photos (largest JPEG and longest side),
 * with the attached photo shown as it would be sent and what that costs
 * in messages and time. Saved for every conversation.
 */
export const ImageCompressionDialog = ({
  open,
  onOpenChange,
  ...form
}: ImageCompressionDialogProps) => (
  <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent>
      <DialogClose />
      {open ? (
        <CompressionForm {...form} onDone={() => onOpenChange(false)} />
      ) : null}
    </DialogContent>
  </Dialog>
);

interface SliderSettingProps {
  label: string;
  description: string;
  /** The value as shown. */
  display: string;
  value: number;
  range: NumberRange;
  onChange: (value: number) => void;
  onCommit: (value: number) => void;
}

const SliderSetting = ({
  label,
  description,
  display,
  value,
  range,
  onChange,
  onCommit,
}: SliderSettingProps) => (
  <div className="flex flex-col gap-2">
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-body font-medium text-primary">{label}</span>
      <span className="text-body text-secondary tabular-nums">{display}</span>
    </div>
    <Slider
      label={label}
      value={[value]}
      min={range.min}
      max={range.max}
      step={range.step}
      onValueChange={([next]) => {
        if (next !== undefined) onChange(next);
      }}
      onValueCommit={([next]) => {
        if (next !== undefined) onCommit(next);
      }}
      className="h-6"
    />
    <p className="m-0 text-help text-secondary">{description}</p>
  </div>
);

const CompressionForm = ({
  source,
  caption,
  settings,
  onSave,
  onDone,
}: Omit<ImageCompressionDialogProps, "open" | "onOpenChange"> & {
  onDone: () => void;
}) => {
  const { t, i18n } = useTranslation("messages");
  const locale = i18n.language;
  // What the sliders show, and what the preview was last compressed with:
  // a drag recompresses once, when it's let go.
  const [draft, setDraft] = useState(settings);
  const [applied, setApplied] = useState(settings);
  const state = useCompressedImage(source, applied);
  const shown =
    state.status === "ready"
      ? state.image
      : state.status === "working"
        ? state.previous
        : undefined;
  const stats = shown ? imageStats(shown, caption, locale) : undefined;
  const percent = new Intl.NumberFormat(locale, { style: "percent" });

  const set = (next: ImageCompressionSettings, commit: boolean) => {
    setDraft(next);
    if (commit) setApplied(next);
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("image.settingsTitle")}</DialogTitle>
        <DialogDescription>{t("image.settingsDescription")}</DialogDescription>
      </DialogHeader>
      <figure className="m-0 flex flex-col items-center gap-2 rounded-card bg-inset p-3">
        <div className="relative flex min-h-32 w-full items-center justify-center">
          {shown ? (
            <img
              src={shown.src}
              alt={t("image.previewAlt")}
              className="block h-auto w-60 max-w-full rounded-md"
            />
          ) : (
            <ImageIcon aria-hidden="true" className="size-8 text-muted" />
          )}
          {state.status === "working" ? (
            <Spinner
              aria-hidden="true"
              className="absolute inset-0 bg-inset/60 text-primary"
            />
          ) : null}
        </div>
        <figcaption
          aria-live="polite"
          className="flex flex-col items-center text-center text-help text-secondary"
        >
          {state.status === "error" ? (
            <span className="text-danger">{t("image.unreadable")}</span>
          ) : state.status === "tooLarge" ? (
            <span className="text-danger">{t("image.tooLarge")}</span>
          ) : stats && shown ? (
            <>
              <span>
                {t("image.previewStats", {
                  size: stats.size,
                  width: stats.width,
                  height: stats.height,
                  quality: percent.format(shown.quality),
                })}
              </span>
              <span>
                {t("image.previewParts", {
                  count: stats.parts,
                  time: stats.time,
                })}
              </span>
            </>
          ) : (
            <span>{t("image.compressing")}</span>
          )}
        </figcaption>
      </figure>
      <SliderSetting
        label={t("image.maxSize")}
        description={t("image.maxSizeDescription")}
        display={formatBytes(draft.maxBytes, locale)}
        value={draft.maxBytes}
        range={IMAGE_MAX_BYTES_RANGE}
        onChange={(maxBytes) => set({ ...draft, maxBytes }, false)}
        onCommit={(maxBytes) => set({ ...draft, maxBytes }, true)}
      />
      <SliderSetting
        label={t("image.maxResolution")}
        description={t("image.maxResolutionDescription")}
        display={t("image.pixels", { value: draft.maxDimension })}
        value={draft.maxDimension}
        range={IMAGE_MAX_DIMENSION_RANGE}
        onChange={(maxDimension) => set({ ...draft, maxDimension }, false)}
        onCommit={(maxDimension) => set({ ...draft, maxDimension }, true)}
      />
      <DialogFooter className="mt-2 gap-2">
        <Button
          variant="ghost"
          className="sm:mr-auto"
          onClick={() => set(DEFAULT_IMAGE_COMPRESSION, true)}
        >
          {t("image.resetDefaults")}
        </Button>
        <Button variant="outline" onClick={onDone}>
          {t("image.cancel")}
        </Button>
        <Button
          onClick={() => {
            onSave(draft);
            onDone();
          }}
        >
          {t("image.save")}
        </Button>
      </DialogFooter>
    </>
  );
};
