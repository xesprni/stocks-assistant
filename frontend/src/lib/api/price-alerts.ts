import { request } from "@/lib/api/transport";
import type { PriceAlerts, PriceAlertWrite } from "@/types/price-alerts";

const endpoint = "/api/v1/price-alerts";

export const listPriceAlerts = (init?: RequestInit) => request<PriceAlerts>(endpoint, init);
export const savePriceAlerts = (rules: PriceAlertWrite) =>
  request<PriceAlerts>(`${endpoint}/rules`, { method: "PUT", body: JSON.stringify(rules) });
export const rearmPriceAlert = (id: number) =>
  request<PriceAlerts>(`${endpoint}/rules/${id}/rearm`, { method: "POST" });
export const deletePriceAlert = (id: number) =>
  request<PriceAlerts>(`${endpoint}/rules/${id}`, { method: "DELETE" });
export const bindPushDevice = (subscription: PushSubscriptionJSON) =>
  request<PriceAlerts>(`${endpoint}/device`, { method: "PUT", body: JSON.stringify(subscription) });
export const unbindPushDevice = () => request<PriceAlerts>(`${endpoint}/device`, { method: "DELETE" });
export const testPushDevice = () => request<PriceAlerts>(`${endpoint}/device/test`, { method: "POST" });
