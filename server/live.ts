// Lightweight Server-Sent Events hub so phones and computers stay in sync in real time.
import type { Response } from 'express';

const clients = new Map<number, Set<Response>>();

export function addLiveClient(userId: number, res: Response) {
  let set = clients.get(userId);
  if (!set) { set = new Set(); clients.set(userId, set); }
  set.add(res);
  res.on('close', () => {
    set?.delete(res);
    if (set && set.size === 0) clients.delete(userId);
  });
}

export interface LiveEvent {
  type: 'change' | 'notice';
  topic?: string;
  id?: number;
  link?: string;
  toast?: string;
  vars?: Record<string, unknown>;
}

/** Sends an update to specific users, or to everyone connected when `userIds` is omitted. */
export function emitLive(event: LiveEvent, userIds?: number[]) {
  const payload = `data: ${JSON.stringify(event)}\n\n`;
  const targets = userIds ? userIds : [...clients.keys()];
  for (const userId of targets) {
    const set = clients.get(userId);
    if (!set) continue;
    for (const res of set) {
      try { res.write(payload); } catch { set.delete(res); }
    }
  }
}
