import { useCallback, useEffect, useState } from "react";

import type { Messages } from "@/i18n";
import { RequestScope } from "@/lib/request-scope";

export type UserCopy = Messages["users"];

export function roleLabel(name: string, copy: UserCopy) {
  return Object.prototype.hasOwnProperty.call(copy.roleLabels, name) ? copy.roleLabels[name as keyof typeof copy.roleLabels] : name;
}

export function permissionLabel(key: string, copy: UserCopy, descriptions: Record<string, string>) {
  return Object.prototype.hasOwnProperty.call(copy.permissionLabels, key)
    ? copy.permissionLabels[key as keyof typeof copy.permissionLabels] : descriptions[key] || key;
}

export function useDirectoryResource<T>(enabled: boolean, get: (init: RequestInit) => Promise<T>, failure: string) {
  const [scope] = useState(() => new RequestScope(get));
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(enabled);

  const reload = useCallback(async () => {
    const read = scope.begin();
    setLoading(true);
    setError("");
    try {
      const result = await get({ signal: read.signal });
      if (read.isCurrent()) setData(result);
    } catch (caught) {
      if (read.isCurrent()) setError(caught instanceof Error ? caught.message : failure);
    } finally {
      if (read.isCurrent()) setLoading(false);
    }
  }, [scope, get, failure]);
  useEffect(() => {
    if (enabled) void reload();
    return () => scope.cancel("read");
  }, [scope, enabled, reload]);

  function commit(update: (last: T) => T) {
    scope.cancel("read");
    setData((last) => last === null ? last : update(last));
    setLoading(false);
    setError("");
  }
  return { data, loading, error, reload, commit };
}
