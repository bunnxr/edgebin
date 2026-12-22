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
      // a few at a time: listing reads the values too, and a long history should not sit in memory at once
      const keys = [];
      for (let startAfter; ;) {
        const part = await storage.list({ prefix, limit: 50, ...(startAfter ? { startAfter } : {}) });
        for (const [name, e] of part) { startAfter = name; if (!dead(e)) keys.push({ name, metadata: e.md ?? undefined }); }
        if (part.size < 50) break;
      }
      return { keys, list_complete: true };
    },
  };
}
