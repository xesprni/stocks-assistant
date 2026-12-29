import { memo, useMemo, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components, type Options } from "react-markdown";
import rehypeRaw from "rehype-raw";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { RenderImagePreview } from "@/components/RenderImagePreview";
import { FinanceChartBlock } from "@/components/chat/FinanceChartBlock";
import { ImagePreviewButton } from "@/components/chat/ImagePreviewButton";
import { parseFinanceChart } from "@/components/chat/finance-chart-model";
import {
  chatHtmlSchema, chatUrlTransform, fencedCode, placeImageArtifacts, planBlockImageArtifacts, previewHtmlFences, separateImageLinks,
} from "@/components/chat/chat-markup";
import { useRenderedImageUrl } from "@/hooks/useRenderedImageUrl";
import { i18n, type AppLanguage } from "@/i18n";
import { renderedImageReference } from "@/lib/rendered-images";
import type { RenderedImage } from "@/types/app";

const markdownPlugins = [remarkGfm];
const noImages: RenderedImage[] = [];
type ArtifactReference = NonNullable<ReturnType<typeof renderedImageReference>>;

/**
 * 将 Markdown 按顶层块切分，保证流式输出期间已闭合段落/代码块被 memo 复用，
 * 避免长研报逐帧 O(N²) 全量重解析。
 */
function splitMarkdownBlocks(content: string): string[] {
  if (!content) return [];
  const lines = content.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let openFence: { marker: string; length: number } | null = null;
  let openHtmlTagDepth = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = /^(?: {0,3})(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      const length = fenceMatch[1].length;
      if (!openFence) {
        openFence = { marker, length };
      } else if (openFence.marker === marker && length >= openFence.length && trimmed === fenceMatch[1]) {
        openFence = null;
      }
      current.push(line);
      continue;
    }

    if (!openFence) {
      if (/^<(?:div|table|details|section|article|blockquote|figure|ul|ol)\b[^>]*>$/i.test(trimmed) && !trimmed.endsWith("/>")) {
        openHtmlTagDepth += 1;
      } else if (/^<\/(?:div|table|details|section|article|blockquote|figure|ul|ol)>$/i.test(trimmed) && openHtmlTagDepth > 0) {
        openHtmlTagDepth -= 1;
      }
    }

    if (!openFence && openHtmlTagDepth === 0 && trimmed === "") {
      if (current.length > 0) {
        blocks.push(current.join("\n"));
        current = [];
      }
      continue;
    }
    current.push(line);
  }
  if (current.length > 0) {
    blocks.push(current.join("\n"));
  }
  return blocks;
}

function hasUnclosedFence(block: string): boolean {
  let openFence: { marker: string; length: number } | null = null;
  for (const line of block.split("\n")) {
    const fenceMatch = /^(?: {0,3})(`{3,}|~{3,})/.exec(line);
    if (!fenceMatch) continue;
    const marker = fenceMatch[1][0];
    const length = fenceMatch[1].length;
    if (!openFence) openFence = { marker, length };
    else if (openFence.marker === marker && length >= openFence.length && line.trim() === fenceMatch[1]) {
      openFence = null;
    }
  }
  return openFence !== null;
}

const MarkdownBlock = memo(function MarkdownBlock({
  block,
  components,
  images,
  language,
  allowRawHtml,
  prependUnplaced,
}: {
  block: string;
  components: Components;
  images: RenderedImage[];
  language: AppLanguage;
  allowRawHtml: boolean;
  prependUnplaced: boolean;
}) {
  const hasHtml = allowRawHtml && block.includes("<");
  const plugins = useMemo<Options["rehypePlugins"]>(() => [
    [previewHtmlFences, i18n[language].chat.htmlSource],
    ...(hasHtml ? [rehypeRaw] : []),
    [rehypeSanitize, chatHtmlSchema],
    separateImageLinks,
    [placeImageArtifacts, images, { prependUnplaced }],
  ], [hasHtml, language, images, prependUnplaced]);
  return (
    <ReactMarkdown components={components} rehypePlugins={plugins} remarkPlugins={markdownPlugins} urlTransform={chatUrlTransform}>
      {block}
    </ReactMarkdown>
  );
});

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
    <ImagePreviewButton alt={alt} className="my-2 inline-flex min-h-11 min-w-11 items-center justify-center align-middle" language={language} src={src}>
      <img
        alt={alt ?? ""}
        className="m-0 max-h-[32rem] max-w-full rounded-md object-contain"
        decoding="async"
        loading="lazy"
        onError={() => setFailed(true)}
        referrerPolicy="no-referrer"
        src={src}
        title={title}
      />
    </ImagePreviewButton>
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

export const ChatMarkdown = memo(function ChatMarkdown({ content, images = noImages, language, pending = false }: {
  content: string;
  images?: RenderedImage[];
  language: AppLanguage;
  pending?: boolean;
}) {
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
        <RenderImagePreview key={artifact.artifact_id} artifact={artifact} language={language} alt={node?.data?.imageAlt} previewInDialog />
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
            {(url) => (
              <ImagePreviewButton alt={typeof children === "string" ? children : undefined} className="text-primary underline" language={language} src={url}>
                {children}
              </ImagePreviewButton>
            )}
          </ArtifactMedia>
        );
      }
      return <a {...props} href={href} rel="noopener noreferrer" target="_blank">{children}</a>;
    },
  }), [language]);
  // 含有引用定义（如 [1]: https://...）时整体解析，避免跨块链接定义失效。
  const hasReferenceDefs = useMemo(() => /^ {0,3}\[[^\]]+\]:\s+/m.test(content), [content]);
  const blocks = useMemo(
    () => (hasReferenceDefs ? (content ? [content] : []) : splitMarkdownBlocks(content)),
    [content, hasReferenceDefs],
  );
  // 仅在多块拆分时做整条消息粒度的产物归属分配；单块交由 AST 原位与顶部统一处理。
  const singleBlockMode = blocks.length === 1;
  const imagePlan = useMemo(
    () => (singleBlockMode ? null : planBlockImageArtifacts(blocks, images)),
    [singleBlockMode, blocks, images],
  );
  const unplacedImages = imagePlan ? imagePlan.unplacedImages : noImages;
  return (
    <>
      {unplacedImages.map((artifact) => (
        <RenderImagePreview key={artifact.artifact_id} artifact={artifact} language={language} previewInDialog />
      ))}
      {blocks.map((block, index) => {
        const isTrailingStreamBlock = pending && index === blocks.length - 1;
        // 流式尾部存在未闭合代码围栏时暂缓 rehypeRaw，避免半截 HTML 反复重建 DOM。
        const allowRawHtml = !(isTrailingStreamBlock && hasUnclosedFence(block));
        const assignedImages = singleBlockMode
          ? images
          : (imagePlan?.blockImages[index]?.length ? imagePlan.blockImages[index] : noImages);
        return (
          <MarkdownBlock
            key={index}
            allowRawHtml={allowRawHtml}
            block={block}
            components={components}
            images={assignedImages}
            language={language}
            prependUnplaced={singleBlockMode}
          />
        );
      })}
    </>
  );
});
