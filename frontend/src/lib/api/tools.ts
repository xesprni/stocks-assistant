import { request } from "@/lib/api/transport";
import type {
  RenderedImageFile,
  ToolListResponse
} from "@/types/app";

export function listTools() {
  return request<ToolListResponse>("/api/v1/tools");
}

export async function getRenderedImage(artifactId: string, filename: RenderedImageFile, signal?: AbortSignal) {
  const blob = await request<Blob>(`/api/v1/tools/render-image/${encodeURIComponent(artifactId)}/${encodeURIComponent(filename)}`, { signal }, "blob");
  if (blob.type.split(";")[0] !== "image/png") throw new Error("Expected a PNG image");
  return blob;
}
