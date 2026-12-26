import type { KV } from "@nats-io/kv"
import { threadKey, type ThreadRecord } from "./schema"

export interface Versioned {
  record: ThreadRecord
  revision: number
}

export class ThreadConflict extends Error {}

export async function readRecord(kv: KV, threadId: string): Promise<Versioned | null> {
  const entry = await kv.get(threadKey(threadId))
  if (!entry || entry.operation !== "PUT" || entry.length === 0) return null
  const record = entry.json<ThreadRecord>()
  // Records of an older schema lack the task fields; they are left out, not migrated.
  if (record.v !== 2) return null
  return { record, revision: entry.revision }
}

export async function createRecord(kv: KV, record: ThreadRecord): Promise<number> {
  try {
    return await kv.create(threadKey(record.id), JSON.stringify(record))
  } catch (error) {
    throw new ThreadConflict(`thread ${record.id} exists: ${(error as Error).message}`)
  }
}

export async function writeRecord(kv: KV, record: ThreadRecord, revision: number): Promise<number> {
  try {
    return await kv.update(threadKey(record.id), JSON.stringify(record), revision)
  } catch (error) {
    throw new ThreadConflict(`thread ${record.id} changed concurrently: ${(error as Error).message}`)
  }
}

/**
 * Applies `change` to the current record by compare-and-set, rereading and
 * retrying when another writer got there first. `change` returns null to
 * leave the record as it is.
 */
export async function mutateRecord(
  kv: KV,
  threadId: string,
  change: (record: ThreadRecord) => ThreadRecord | null,
  attempts = 5,
): Promise<Versioned | null> {
  for (let i = 0; i < attempts; i++) {
    const current = await readRecord(kv, threadId)
    if (!current) return null
    const next = change(current.record)
    if (!next) return current
    try {
      return { record: next, revision: await writeRecord(kv, next, current.revision) }
    } catch (error) {
      if (!(error instanceof ThreadConflict) || i === attempts - 1) throw error
    }
  }
  return null
}

export async function listRecords(kv: KV, role?: string): Promise<ThreadRecord[]> {
  const keys: string[] = []
  for await (const key of await kv.keys()) keys.push(key)
  const records: ThreadRecord[] = []
  for (const key of keys) {
    const current = await readRecord(kv, key)
    if (current && (role === undefined || current.record.role === role)) records.push(current.record)
  }
  return records.sort((a, b) => a.createdAt - b.createdAt)
}
