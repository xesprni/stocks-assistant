import { useCallback, useEffect, useRef, useState } from "react";

import type { ConfirmDialogOptions, ConfirmFn } from "@/components/common/ConfirmDialog";
import { useToast } from "@/components/common/Toast";
import { formatTemplate, securityCopy, type AppLanguage } from "@/i18n";
import { deleteLoginDevice, deleteLoginRecord, getAuthSessionGeneration, listLoginSessions, revokeLoginSession, revokeOtherLoginDevices } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { RequestScope } from "@/lib/request-scope";
import type { LoginRecord, LoginSession, LoginSessionListResponse } from "@/types/app";
import { deviceInfo, sessionKey } from "./session-utils";

export interface DeviceActions {
  pending: string | null;
  signOut: (device: LoginSession) => void;
  removeDevice: (device: LoginSession) => void;
  removeRecord: (device: LoginSession, record: LoginRecord) => void;
}

export function useLoginDevices(language: AppLanguage, confirmAction: ConfirmFn) {
  const auth = useAuth();
  const { showToast } = useToast();
  const t = securityCopy[language];
  const isAdmin = auth.permissions.has("*") || Boolean(auth.user?.roles.includes("admin"));
  const [requests] = useState(() => new RequestScope(auth.user?.id));
  const [data, setData] = useState<LoginSessionListResponse | null>(null);
  const [updatedAt, setUpdatedAt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const lock = useRef(false);

  const load = useCallback(async () => {
    const read = requests.begin();
    setLoading(true);
    setError("");
    try {
      const result = await listLoginSessions({ signal: read.signal });
      if (read.isCurrent()) {
        setData(result);
        setUpdatedAt(Date.now());
      }
    } catch (caught) {
      if (read.isCurrent()) setError(caught instanceof Error ? caught.message : t.loadFailed);
    } finally {
      if (read.isCurrent()) setLoading(false);
    }
  }, [requests, t.loadFailed]);

  useEffect(() => {
    void load();
    return () => requests.cancel("read");
  }, [load, requests]);
  useEffect(() => () => requests.reset(requests.key), [requests]);

  async function perform(key: string, options: ConfirmDialogOptions, action: () => Promise<{ message: string; current?: boolean }>) {
    if (lock.current) return;
    lock.current = true;
    const scope = requests.capture();
    const generation = getAuthSessionGeneration();
    setPending(key);
    try {
      if (!await confirmAction(options) || !scope.isCurrent() || generation !== getAuthSessionGeneration()) return;
      const result = await action();
      if (generation !== getAuthSessionGeneration()) return;
      if (scope.isCurrent()) showToast({ kind: "success", message: result.message });
      if (result.current) await auth.logout();
      else if (scope.isCurrent()) await load();
    } catch (caught) {
      if (!scope.isCurrent()) return;
      const detail = caught instanceof Error ? caught.message : t.actionFailed;
      showToast({ kind: "error", message: detail === "Current login device could not be verified; please sign in again" ? t.noCurrentHint : detail });
    } finally {
      lock.current = false;
      if (scope.isCurrent()) setPending(null);
    }
  }

  const confirmation = (title: string, description: string, confirmText: string) =>
    ({ title, description, confirmText, cancelText: t.cancel, destructive: true });
  function target(device: LoginSession) {
    const name = deviceInfo(device.user_agent, t.unknownDevice).name;
    return device.user_id === auth.user?.id ? name : formatTemplate(t.ownedDevice, { owner: device.username, device: name });
  }

  const actions: DeviceActions = {
    pending,
    signOut(device) {
      void perform(`revoke:${sessionKey(device)}`, confirmation(device.is_current ? t.signOutHere : t.signOutConfirm,
        device.is_current ? t.currentBody : formatTemplate(t.signOutBody, { device: target(device) }), t.signOut), async () => {
        const result = await revokeLoginSession(device.id, isAdmin ? device.user_id : undefined);
        return { message: t.signedOut, current: result.revoked_current };
      });
    },
    removeDevice(device) {
      const body = formatTemplate(t.deleteDeviceBody, { device: target(device) });
      void perform(`delete:${sessionKey(device)}`, confirmation(t.deleteDeviceConfirm,
        device.is_current ? `${body} ${t.currentBody}` : body, t.confirmDelete), async () => {
        const result = await deleteLoginDevice(device.id, isAdmin ? device.user_id : undefined);
        return { message: t.deleted, current: result.deleted_current };
      });
    },
    removeRecord(device, record) {
      const mayBeCurrent = record.is_current || (device.is_current && !device.records.some((item) => item.is_current));
      const body = `${target(device)} · ${t.deleteRecordBody}`;
      void perform(`record:${record.id}`, confirmation(t.deleteRecordConfirm,
        mayBeCurrent ? `${body} ${t.currentBody}` : body, t.confirmDelete), async () => {
        const result = await deleteLoginRecord(device.id, record.id, isAdmin ? device.user_id : undefined);
        return { message: t.deleted, current: result.deleted_current };
      });
    },
  };

  function signOutOthers() {
    void perform("others", confirmation(t.othersConfirm, t.othersBody, t.signOutOthers), async () => {
      const result = await revokeOtherLoginDevices();
      return { message: formatTemplate(t.othersSuccess, { count: result.revoked_devices }) };
    });
  }
  return { data, loading, load, error, updatedAt, isAdmin, actions, signOutOthers };
}
