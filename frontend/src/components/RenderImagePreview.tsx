import { Download, Expand, ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { useState } from "react";

import { ImagePreviewButton } from "@/components/chat/ImagePreviewButton";
import { Button } from "@/components/ui/button";
import { useRenderedImageUrl } from "@/hooks/useRenderedImageUrl";
import { i18n, type AppLanguage } from "@/i18n";
import { cn } from "@/lib/utils";
import type { RenderedImage, RenderedImageFile } from "@/types/app";

export function RenderImagePreview({ artifact, language, alt, previewInDialog = false }: {
  artifact: RenderedImage;
  language: AppLanguage;
  alt?: string;
  previewInDialog?: boolean;
}) {
  const text = i18n[language].chat;
  const [selected, setSelected] = useState<RenderedImageFile>("image.png");
  const original = useRenderedImageUrl(artifact.artifact_id, "image.png");
  const inspection = useRenderedImageUrl(artifact.artifact_id, selected === "image.png" ? null : selected);
  const preview = selected === "image.png" ? original : inspection;
  const options = [
    { key: "image", file: "image.png", label: text.imageFull },
    { key: "top", file: "top.png", label: text.imageTop },
    { key: "middle", file: "middle.png", label: text.imageMiddle },
    { key: "bottom", file: "bottom.png", label: text.imageBottom },
    { key: "mobile", file: "mobile.png", label: text.imageMobile },
  ] as const;
  const views = options.filter((option) => option.key === "image" || artifact.files[option.key]);
  const currentLabel = options.find((option) => option.file === selected)?.label ?? text.imageFull;
  const imageAlt = `${alt || text.renderedImage} · ${currentLabel}`;
  const OpenIcon = previewInDialog ? Expand : ExternalLink;
  const dimensionsLabel = `${artifact.width} × ${artifact.height} px · PNG`;
  const triggerClass = "group/img relative flex min-h-14 w-full items-center justify-center overflow-hidden bg-muted/10 p-1.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
  const thumbnail = preview.url && (
    <>
      <img
        alt={imageAlt}
        className="mx-auto block max-h-[380px] max-w-full rounded-lg object-contain transition-transform duration-200 group-hover/img:scale-[1.01]"
        decoding="async"
        loading="lazy"
        src={preview.url}
      />
      <span
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 top-2.5 grid size-7 place-items-center rounded-full bg-black/50 text-white opacity-0 shadow-sm backdrop-blur-md transition-opacity duration-150 group-hover/img:opacity-100 group-focus-visible/img:opacity-100"
      >
        <OpenIcon className="size-3.5" />
      </span>
    </>
  );

  return (
    <figure
      aria-label={text.renderedImage}
      className="not-prose my-2.5 inline-flex w-fit max-w-full flex-col overflow-hidden rounded-xl border border-border/55 bg-muted/20 shadow-sm"
    >
      {preview.error ? (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 text-xs text-destructive" role="alert">
          <span>{text.imageLoadFailed}: {preview.error}</span>
          <Button className="h-7 px-2 text-xs" onClick={preview.retry} size="sm" variant="ghost">
            <RefreshCw className="size-3.5" />{text.imageRetry}
          </Button>
        </div>
      ) : preview.url ? (
        previewInDialog ? (
          <ImagePreviewButton alt={imageAlt} className={triggerClass} language={language} src={preview.url}>
            {thumbnail}
          </ImagePreviewButton>
        ) : (
          <a className={triggerClass} href={preview.url} rel="noreferrer" target="_blank" title={text.imageOpen}>
            {thumbnail}
          </a>
        )
      ) : (
        <div className="flex min-h-24 min-w-44 items-center justify-center gap-2 px-4 text-xs text-muted-foreground" role="status">
          <Loader2 className="size-3.5 animate-spin" />{text.imageLoading}
        </div>
      )}

      {(views.length > 1 || original.url) ? (
        <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border/40 bg-background/65 px-2 py-1.5 backdrop-blur-sm">
          {views.length > 1 ? (
            <div className="flex flex-wrap items-center gap-0.5 rounded-lg bg-muted/60 p-0.5" role="group" aria-label={text.imageInspections}>
              {views.map((option) => {
                const active = selected === option.file;
                return (
                  <button
                    aria-pressed={active}
                    className={cn(
                      "rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      active
                        ? "bg-background text-foreground shadow-sm"
                        : "text-muted-foreground hover:text-foreground",
                    )}
                    key={option.file}
                    onClick={() => setSelected(option.file)}
                    type="button"
                  >
                    {option.label}
                  </button>
                );
              })}
            </div>
          ) : (
            <span className="px-1 text-[11px] text-muted-foreground/80">{dimensionsLabel}</span>
          )}
          {original.url ? (
            <a
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              download={`render-${artifact.artifact_id}.png`}
              href={original.url}
              title={dimensionsLabel}
            >
              <Download aria-hidden="true" className="size-3" />
              <span>{text.imageDownload}</span>
            </a>
          ) : null}
        </figcaption>
      ) : null}
    </figure>
  );
}
