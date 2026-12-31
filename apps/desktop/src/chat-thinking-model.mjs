// Chat thinking labels and state. Kept pure so the transcript can use the same
// duration rules without coupling the animation to the session renderer.
import { t } from "../electron/i18n/index.mjs";

export function thinkingDurationMs(start, stop) {
  if (start == null || stop == null) return undefined;
  const from = typeof start === "number" ? start : new Date(start).getTime();
  const to = typeof stop === "number" ? stop : new Date(stop).getTime();
  return Number.isNaN(from) || Number.isNaN(to) || to <= from ? undefined : to - from;
}

export function thinkingDurationLabel(ms, translate = t) {
  const seconds = Math.round((Number(ms) || 0) / 1000);
  if (seconds <= 0) return undefined;
  if (seconds < 60) return translate("Thought for {seconds}s", { seconds });
  const minutes = Math.floor(seconds / 60), restSeconds = seconds % 60;
  if (minutes < 60) return restSeconds > 0
    ? translate("Thought for {minutes}m {seconds}s", { minutes, seconds: restSeconds })
    : translate("Thought for {minutes}m", { minutes });
  const hours = Math.floor(minutes / 60), restMinutes = minutes % 60;
  return restMinutes > 0
    ? translate("Thought for {hours}h {minutes}m", { hours, minutes: restMinutes })
    : translate("Thought for {hours}h", { hours });
}

export function chatThinkingLabel(items, translate = t) {
  let total = 0;
  for (const item of Array.isArray(items) ? items : [items])
    total += thinkingDurationMs(item?.startedAtMs, item?.completedAtMs) ?? 0;
  return thinkingDurationLabel(total, translate) ?? translate("Thought process");
}

export function chatThoughtState(item, isStreaming = false) {
  return isStreaming && !Number.isFinite(item?.completedAtMs) ? "busy" : "done";
}
