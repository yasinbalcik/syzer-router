// Safe operational metadata only: never persist prompts, replies or remote error bodies.
import { randomUUID } from 'node:crypto';

export function activity(d, event, now = Date.now()) {
  const entry = { id: randomUUID(), at: now, ...event };
  return { ...d, activity: [...(d.activity || []), entry].slice(-200) };
}

export const notificationDefaults = { enabled: true, threshold: 20 };

export function remainingQuota(quota, now = Date.now()) {
  const windows = (quota?.windows || []).filter(w => !w.unlimited && (!w.resetAt || w.resetAt > now) && Number.isFinite(w.remainingPercent));
  const values = windows.map(w => w.remainingPercent);
  if (!values.length) return null;
  return { percent: Math.max(0, Math.min(100, Math.min(...values))), resetAt: windows.filter(w => w.remainingPercent === Math.min(...values)).map(w => w.resetAt).find(Boolean) || null };
}

export function quotaAlert(d, accountId, quota, now) {
  const settings = { ...notificationDefaults, ...d.notificationSettings };
  const value = remainingQuota(quota, now);
  if (!value || quota?.error) return d;
  const previous = d.quotaAlertState?.[accountId];
  const low = value.percent <= settings.threshold;
  const state = { low, threshold: settings.threshold, resetAt: value.resetAt };
  let next = { ...d, quotaAlertState: { ...d.quotaAlertState, [accountId]: state } };
  if (!settings.enabled || !low || (previous?.low && previous.threshold === state.threshold && previous.resetAt === state.resetAt)) return next;
  next = activity(next, { type: 'quota_low', accountId, providerId: d.accounts[accountId]?.providerId, remainingPercent: value.percent, threshold: settings.threshold }, now);
  return { ...next, pendingNotifications: [...(next.pendingNotifications || []), { id: next.activity.at(-1).id, accountId, remainingPercent: value.percent, at: now }].slice(-50) };
}
