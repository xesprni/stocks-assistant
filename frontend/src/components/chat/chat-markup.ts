import type { Element, ElementContent, Root } from "hast";
import { defaultUrlTransform, type UrlTransform } from "react-markdown";
import rehypeRaw from "rehype-raw";
import { defaultSchema, type Options as SanitizeSchema } from "rehype-sanitize";
import type { Plugin } from "unified";
import { SKIP, visit } from "unist-util-visit";
import { renderedImageReference } from "@/lib/rendered-images";
import type { RenderedImage } from "@/types/app";

declare module "hast" {
  interface ElementData {
    chatArtifact?: RenderedImage;
    imageAlt?: string;
  }
}

export const chatHtmlSchema: SanitizeSchema = {
  ...defaultSchema,
  tagNames: [
    ...(defaultSchema.tagNames ?? []).filter((name) => name !== "source" && name !== "picture"),
    "article", "aside", "caption", "figcaption", "figure", "footer", "header", "main", "mark", "time",
  ],
  attributes: {
    ...defaultSchema.attributes,
    "*": ["id", "title", "lang", "dir"],
    img: ["src", "alt"],
    details: ["open"],
    input: [...(defaultSchema.attributes?.input ?? []), "checked"],
    ol: [...(defaultSchema.attributes?.ol ?? []), "start"],
    td: ["align", "colSpan", "rowSpan"],
    th: ["align", "colSpan", "rowSpan", "scope"],
    time: ["dateTime"],
  },
  strip: ["head", "title", "style", "script", "iframe", "object", "embed", "template", "svg", "math", "form"],
  protocols: { ...defaultSchema.protocols, src: ["http", "https", "data"] },
};

export const chatUrlTransform: UrlTransform = (url, key, node) => {
  if (node.tagName === "img" && key === "src" && /^data:/i.test(url)) {
    return /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z\d+/]+={0,2}$/i.test(url) ? url : undefined;
  }
  return defaultUrlTransform(url) || undefined;
};

function containsImage(child: ElementContent): boolean {
  return child.type === "element" && (child.tagName === "img" || child.children.some(containsImage));
}

export const separateImageLinks: Plugin<[], Root> = () => (tree) => {
  visit(tree, "element", (node, position, parent) => {
    if (node.tagName !== "a" || !parent || position === undefined) return;
    const index = node.children.findIndex(containsImage);
    const branch = node.children[index];
    if (branch?.type !== "element") return;

    // 把图片留给预览按钮，保留它前后的文字链接，包括图片外层的强调等格式。
    const { id, ...properties } = node.properties;
    const link = (children: ElementContent[]): Element[] =>
      children.length ? [{ type: "element", tagName: "a", properties, children }] : [];
    if (branch.tagName !== "img") branch.children = link(branch.children);
    const children = [...link(node.children.slice(0, index)), branch, ...link(node.children.slice(index + 1))];
    if (id) {
      node.tagName = "span";
      node.properties = { id };
      node.children = children;
    } else {
      parent.children.splice(position, 1, ...children);
      return [SKIP, position];
    }
  });
};

export function fencedCode(node?: Element) {
  const code = node?.children.length === 1 ? node.children[0] : undefined;
  if (code?.type !== "element" || code.tagName !== "code") return;
  const classes = code.properties.className;
  const language = Array.isArray(classes) && classes.find((item) => String(item).startsWith("language-"));
  const text = code.children[0];
  if (language && code.children.length === 1 && text.type === "text") {
    return { language: String(language).slice("language-".length).toLowerCase(), source: text.value.replace(/\n$/, "") };
  }
}

const parseHtml = rehypeRaw();

export const previewHtmlFences: Plugin<[string], Root> = (sourceLabel) => (tree, file) => {
  visit(tree, "element", (node) => {
    if (node.tagName !== "pre") return;
    const code = fencedCode(node);
    if (code?.language !== "html") return;
    // 每个示例独立解析，未闭合的标签不会吞掉源码或后续消息正文。
    const fragment = parseHtml({ type: "root", children: [{ type: "raw", value: code.source }] }, file);
    const source = { ...node };
    node.tagName = "section";
    node.children = [
      ...fragment.children.filter((child) => child.type !== "doctype"),
      { type: "element", tagName: "details", properties: {}, children: [
        { type: "element", tagName: "summary", properties: {}, children: [{ type: "text", value: sourceLabel }] },
        source,
      ] },
    ];
    return SKIP;
  });
};

const FENCED_CODE_RE = /(?:^|\n)[ \t]{0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]{0,3}\1[ \t]*(?=\n|$)|$)/g;
const INLINE_CODE_RE = /`[^`\n]+`/g;
const MARKDOWN_IMAGE_RE = /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+["'][^"']*["'])?\s*\)/g;
const HTML_IMG_SRC_RE = /<img\b[^>]*\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s"'=<>`]+))/gi;

function stripCodeSegments(markdown: string): string {
  return markdown.replace(FENCED_CODE_RE, "\n").replace(INLINE_CODE_RE, "");
}

function referencedImageArtifactIds(block: string): string[] {
  const cleaned = stripCodeSegments(block);
  const ids: string[] = [];
  for (const match of cleaned.matchAll(MARKDOWN_IMAGE_RE)) {
    const ref = renderedImageReference(match[1]);
    if (ref?.filename === "image.png") ids.push(ref.artifactId);
  }
  for (const match of cleaned.matchAll(HTML_IMG_SRC_RE)) {
    const src = match[1] ?? match[2] ?? match[3];
    const ref = renderedImageReference(src);
    if (ref?.filename === "image.png") ids.push(ref.artifactId);
  }
  return ids;
}

/**
 * 在整条消息粒度为分块 Markdown 分配制图产物，避免每个段落各自插入同一张未引用图片。
 */
export function planBlockImageArtifacts(
  blocks: string[],
  images: RenderedImage[],
): { blockImages: RenderedImage[][]; unplacedImages: RenderedImage[] } {
  if (!images.length) {
    return { blockImages: blocks.map(() => []), unplacedImages: [] };
  }
  const remaining = new Map(images.map((image) => [image.artifact_id, image]));
  const blockImages = blocks.map((block) => {
    if (!remaining.size) return [];
    const assigned: RenderedImage[] = [];
    for (const artifactId of referencedImageArtifactIds(block)) {
      const artifact = remaining.get(artifactId);
      if (!artifact) continue;
      remaining.delete(artifactId);
      assigned.push(artifact);
    }
    return assigned;
  });
  return { blockImages, unplacedImages: Array.from(remaining.values()) };
}

export const placeImageArtifacts: Plugin<[RenderedImage[], { prependUnplaced?: boolean }?], Root> =
  (images, options) => (tree) => {
    if (!images.length) return;
    const prependUnplaced = options?.prependUnplaced ?? true;
    const remaining = new Map(images.map((image) => [image.artifact_id, image]));
    visit(tree, "element", (node) => {
      const onlyChild = node.tagName === "p" && node.children.length === 1 ? node.children[0] : undefined;
      const img = onlyChild?.type === "element" ? onlyChild : node;
      if (img.tagName !== "img") return;
      const reference = renderedImageReference(img.properties.src);
      if (reference?.filename !== "image.png") return;
      const artifact = remaining.get(reference.artifactId);
      if (!artifact) return;
      remaining.delete(reference.artifactId);
      if (onlyChild === img) {
        node.tagName = "figure";
        node.children = [];
        node.data = { chatArtifact: artifact, imageAlt: String(img.properties.alt || "") };
      }
    });
    if (!prependUnplaced || !remaining.size) return;
    // 正文未引用的产物也要立即显示。标记只在过滤后的语法树上生成。
    tree.children.unshift(...Array.from(remaining.values(), (chatArtifact): Element => ({
      type: "element", tagName: "figure", properties: {}, data: { chatArtifact }, children: [],
    })));
  };
