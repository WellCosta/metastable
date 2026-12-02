// Local persistence (IndexedDB via Dexie): saved scenarios and pinned baselines.
import Dexie, { type Table } from 'dexie';
import type { Bucket, InputEvent, Scenario } from '../engine/types';

export interface SavedScenario { id?: number; name: string; savedAt: number; scenario: Scenario }
export interface SavedBaseline { id?: number; name: string; savedAt: number; scenario: Scenario; inputs: InputEvent[]; series: Bucket[] }

class Db extends Dexie {
  scenarios!: Table<SavedScenario, number>;
  baselines!: Table<SavedBaseline, number>;
  constructor() {
    super('metastable');
    this.version(1).stores({ scenarios: '++id, name, savedAt', baselines: '++id, name, savedAt' });
  }
}

export const db = new Db();

export async function safe<T>(f: () => Promise<T>, fallback: T): Promise<T> {
  try { return await f(); } catch { return fallback; }
}
