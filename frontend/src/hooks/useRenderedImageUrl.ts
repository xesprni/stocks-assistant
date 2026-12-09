import { useEffect, useState } from "react";
import { getRenderedImage } from "@/lib/api/tools";
import type { RenderedImageFile } from "@/types/app";

export function useRenderedImageUrl(artifactId: string, filename: RenderedImageFile | null) {
  const [attempt, setAttempt] = useState(0);
  const key = `${artifactId}:${filename}:${attempt}`;
  const [state, setState] = useState({ key: "", url: "", error: "" });
  useEffect(() => {
    if (!filename) return;
    const controller = new AbortController();
    let objectUrl = "";
    void getRenderedImage(artifactId, filename, controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setState({ key, url: objectUrl, error: "" });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted) {
        setState({ key, url: "", error: error instanceof Error ? error.message : "Request failed" });
      }
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [artifactId, filename, key]);
  return {
    url: state.key === key ? state.url : "",
    error: state.key === key ? state.error : "",
    retry: () => setAttempt((value) => value + 1),
  };
}
