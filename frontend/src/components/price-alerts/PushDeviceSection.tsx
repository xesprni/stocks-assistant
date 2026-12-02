import { Bell, BellRing } from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { formatTemplate, type Messages } from "@/i18n";
import { bindPushDevice, getAuthSessionGeneration, testPushDevice, unbindPushDevice } from "@/lib/api";
import { applicationServerKey, inspectPushDevice, pushSupported } from "@/lib/price-alert-device";
import type { PriceAlerts } from "@/types/price-alerts";

type Device = Awaited<ReturnType<typeof inspectPushDevice>>;

export function PushDeviceSection({ data, busy, copy, mutate }: {
  data: PriceAlerts;
  busy: boolean;
  copy: Messages["priceAlerts"];
  mutate: (command: () => Promise<PriceAlerts>) => Promise<boolean>;
}) {
  const [device, setDevice] = useState<Device | null>(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [testAccepted, setTestAccepted] = useState(false);
  const supported = window.location.protocol === "https:" && pushSupported();
  useEffect(() => {
    if (!supported) return;
    let active = true;
    setError("");
    inspectPushDevice().then((value) => { if (active) setDevice(value); })
      .catch((e) => { if (active) setError(String(e instanceof Error ? e.message : e)); });
    return () => { active = false; };
  }, [supported, version]);
  const enabled = Boolean(device?.fingerprint && device.fingerprint === data.device_fingerprint);
  const denied = supported && Notification.permission === "denied";
  const key = applicationServerKey(data.public_key);
  const existingKey = device?.subscription?.options?.applicationServerKey;
  const keyChanged = existingKey && (existingKey.byteLength !== key.byteLength ||
    new Uint8Array(existingKey).some((value, index) => value !== key[index]));

  async function toggle() {
    if (!device) return;
    const generation = getAuthSessionGeneration();
    setTestAccepted(false);
    const ok = await mutate(async () => {
      if (enabled || keyChanged) {
        const result = await unbindPushDevice();
        await device.subscription?.unsubscribe();
        return result;
      }
      // Safari 要求订阅请求直接由点按触发，注册 worker、读取公钥都在按钮启用前完成。
      const subscription = device.subscription ?? await device.registration.pushManager.subscribe({
        userVisibleOnly: true, applicationServerKey: key,
      });
      // 系统权限弹窗可能跨越注销或账号切换，不把原账号的操作提交给新身份。
      if (generation !== getAuthSessionGeneration()) throw new DOMException("Authentication session changed", "AbortError");
      return bindPushDevice(subscription.toJSON());
    });
    if (ok) setDevice(null);
    setVersion((current) => current + 1);
  }

  return (
    <section className="space-y-2 border-b border-border pb-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{copy.device}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {enabled ? copy.deviceOn : formatTemplate(copy.devices, { count: data.device_count })}
          </p>
        </div>
        {supported && <Button type="button" variant="outline" size="sm"
          disabled={busy || !device || (denied && !enabled && !keyChanged)} onClick={() => void toggle()}>
          {enabled ? <BellRing /> : <Bell />}
          {keyChanged ? copy.reconnect : enabled ? copy.disable : copy.enable}
        </Button>}
      </div>
      {enabled && <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" type="button" variant="ghost" disabled={busy}
          onClick={async () => setTestAccepted(await mutate(testPushDevice))}>{copy.test}</Button>
        {testAccepted && <span role="status" className="text-xs text-muted-foreground">{copy.testAccepted}</span>}
      </div>}
      {!enabled && <p className="text-xs leading-relaxed text-muted-foreground">{denied ? copy.denied : copy.install}</p>}
      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
    </section>
  );
}
