import { memo, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { RenderImagePreview } from "@/components/RenderImagePreview";
import { FinanceChartBlock } from "@/components/chat/FinanceChartBlock";
import { parseFinanceChart } from "@/components/chat/finance-chart-model";
import {
  chatHtmlSchema, chatUrlTransform, fencedCode, placeImageArtifacts, previewHtmlFences,
} from "@/components/chat/chat-markup";
import { useRenderedImageUrl } from "@/hooks/useRenderedImageUrl";
import { i18n, type AppLanguage } from "@/i18n";
import { renderedImageReference } from "@/lib/rendered-images";
import type { RenderedImage } from "@/types/app";

const markdownPlugins = [remarkGfm];
const noImages: RenderedImage[] = [];
type ArtifactReference = NonNullable<ReturnType<typeof renderedImageReference>>;

function InlineImage({ src, alt, title, language }: {
  src?: string;
  alt?: string;
  title?: string;
  language: AppLanguage;
}) {
  const [failed, setFailed] = useState(false);
  if (!src || failed) {
    const label = [i18n[language].chat.imageLoadFailed, alt].filter(Boolean).join(" · ");
    return <span className="text-muted-foreground">{label}</span>;
  }
  return (
    <img
      alt={alt ?? ""}
      className="my-2 max-h-[32rem] max-w-full rounded-md object-contain"
      decoding="async"
      loading="lazy"
      onError={() => setFailed(true)}
      referrerPolicy="no-referrer"
      src={src}
      title={title}
    />
  );
}

function ArtifactMedia({ reference, language, children }: {
  reference: ArtifactReference;
  language: AppLanguage;
  children: (url: string) => ReactNode;
}) {
  const preview = useRenderedImageUrl(reference.artifactId, reference.filename);
  const copy = i18n[language].chat;
  if (preview.error) {
    return (
      <span className="text-muted-foreground">
        {copy.imageLoadFailed} <button className="underline" type="button" onClick={preview.retry}>{copy.imageRetry}</button>
      </span>
    );
  }
  return preview.url ? children(preview.url) : <span className="text-muted-foreground" role="status">{copy.imageLoading}</span>;
}

export const ChatMarkdown = memo(function ChatMarkdown({ content, images = noImages, language }: {
  content: string;
  images?: RenderedImage[];
  language: AppLanguage;
}) {
  const hasHtml = content.includes("<");
  const plugins = useMemo<Options["rehypePlugins"]>(() => [
    [previewHtmlFences, i18n[language].chat.htmlSource],
    ...(hasHtml ? [rehypeRaw] : []),
    [rehypeSanitize, chatHtmlSchema],
    [placeImageArtifacts, images],
  ], [hasHtml, language, images]);
  const components = useMemo<Components>(() => ({
    pre({ node, children }) {
      const code = fencedCode(node);
      if (code && ["finance-chart", "finance_chart", "financechart"].includes(code.language)) {
        const chart = parseFinanceChart(code.source);
        if (chart) return <FinanceChartBlock chart={chart} language={language} />;
      }
      return <pre className="max-w-full overflow-x-auto">{children}</pre>;
    },
    table({ node: _node, ...props }) {
      return <div className="max-w-full overflow-x-auto"><table {...props} /></div>;
    },
    figure({ node, ...props }) {
      const artifact = node?.data?.chatArtifact;
      if (!artifact) return <figure {...props} />;
      return (
        <RenderImagePreview key={artifact.artifact_id} artifact={artifact} language={language} alt={node?.data?.imageAlt} />
      );
    },
    img({ src, alt, title }) {
      const url = typeof src === "string" ? src : undefined;
      const reference = renderedImageReference(url);
      if (reference) {
        return (
          <ArtifactMedia reference={reference} language={language}>
            {(blobUrl) => <InlineImage key={blobUrl} src={blobUrl} alt={alt} title={title} language={language} />}
          </ArtifactMedia>
        );
      }
      return <InlineImage key={url} src={url} alt={alt} title={title} language={language} />;
    },
    a({ node: _node, href, children, ...props }) {
      if (!href) return <span>{children}</span>;
      if (href.startsWith("#")) {
        return <a {...props} href={`#${chatHtmlSchema.clobberPrefix}${href.slice(1)}`}>{children}</a>;
      }
      const reference = renderedImageReference(href);
      if (reference) {
        return (
          <ArtifactMedia reference={reference} language={language}>
            {(url) => <a {...props} href={url} rel="noreferrer" target="_blank">{children}</a>}
          </ArtifactMedia>
        );
      }
      return <a {...props} href={href} rel="noreferrer" target="_blank">{children}</a>;
    },
  }), [language]);
  return (
    <ReactMarkdown components={components} rehypePlugins={plugins} remarkPlugins={markdownPlugins} urlTransform={chatUrlTransform}>
      {content}
    </ReactMarkdown>
  );
});
