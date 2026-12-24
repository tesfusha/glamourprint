// Lightweight Server-Sent Events hub so phones and computers stay in sync in real time.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { Response } from 'express';

/** People practising are in a room of their own; everyone else is in the empty one. The same user number exists in each. */
export const liveRoom = new AsyncLocalStorage<string>();
const here = (userId: number) => `${liveRoom.getStore() ?? ''}:${userId}`;
const clients = new Map<string, Set<Response>>();

export function addLiveClient(userId: number, res: Response) {
  const key = here(userId);
  let set = clients.get(key);
  if (!set) { set = new Set(); clients.set(key, set); }
  set.add(res);
  res.on('close', () => {
    set?.delete(res);
    if (set && set.size === 0) clients.delete(key);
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
  const room = `${liveRoom.getStore() ?? ''}:`;
  const targets = userIds ? userIds.map(here) : [...clients.keys()].filter((key) => key.startsWith(room));
  for (const key of targets) {
    const set = clients.get(key);
    if (!set) continue;
    for (const res of set) {
      try { res.write(payload); } catch { set.delete(res); }
    }
  }
}
