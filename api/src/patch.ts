type IsOptional<T, K extends keyof T> = object extends Pick<T, K> ? true : false

// null is allowed only for a field the record can do without.
export type Changes<T> = { [K in keyof T]?: T[K] | (IsOptional<T, K> extends true ? null : never) }

// PATCH semantics: an omitted field is unchanged, null removes an optional field, and any other
// value replaces the field whole (an object is never merged).
export function applyChanges<T extends object>(record: T, changes: Changes<NoInfer<T>>): T {
  const fields = new Map<string, unknown>(Object.entries(record))
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) continue
    if (value === null) fields.delete(key)
    else fields.set(key, value)
  }
  return Object.fromEntries(fields) as T
}
