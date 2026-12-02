// A KV-shaped wrapper over a Durable Object's own storage, so store.js (page + revision logic)
// runs unchanged inside each page's room. Values carry their metadata and expiry together.

const dead = (e) => !e || (e.exp && e.exp * 1000 <= Date.now());

export function doKV(storage) {
  return {
    async getWithMetadata(key) {
      const e = await storage.get(key);
      return dead(e) ? { value: null, metadata: null } : { value: e.v, metadata: e.md ?? null };
    },
    async get(key) {
      return (await this.getWithMetadata(key)).value;
    },
    async put(key, value, opts = {}) {
      await storage.put(key, { v: String(value), md: opts.metadata ?? null, exp: opts.expiration || 0 });
    },
    async delete(key) {
      await storage.delete(key);
    },
    async list({ prefix = '' } = {}) {
      const all = await storage.list({ prefix });
      const keys = [];
      for (const [name, e] of all) if (!dead(e)) keys.push({ name, metadata: e.md ?? undefined });
      return { keys, list_complete: true };
    },
  };
}
