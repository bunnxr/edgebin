// Stops people from guessing login tokens. Every way in (pages, /api, curl, /mcp and the live connection) asks login() here.
//
//   * 10 different wrong tokens from one network address within 15 minutes lock that address out for 15 minutes;
//     each lock after that lasts twice as long as the one before (up to a day). A quiet day clears the record.
//   * While an address is locked the right token is refused with the same answer, so a guess never shows it was right.
//   * The same wrong token again is not another guess: a device with an old saved token cannot lock its owner out.
//   * Reading public pages without a token always works.
//
// The count is kept in one small Durable Object per address, so guessing from many places never slows the rest down.
// Each Worker copy also remembers recent answers, so a logged-in reader costs one question every ten minutes, not one per request.

const TRIES = 10;
const WINDOW = 15 * 60_000;
const LOCK = 15 * 60_000;
const LOCK_MAX = 24 * 3600_000;
const FORGET = 24 * 3600_000;

export class Guard {
  constructor(ctx) {
    this.st = ctx.storage;
  }

  // { bad: mark of a wrong token } counts it; without it, only asks. -> { until: locked until (ms), or 0 }
  async fetch(request) {
    const { bad } = await request.json();
    const now = Date.now();
    const s = (await this.st.get('s')) || { seen: [], since: 0, until: 0, locks: 0 };
    if (s.until > now) return Response.json({ until: s.until }); // nothing is stored while locked: a flood costs no writes
    if (bad) {
      if (now - s.since > WINDOW) { s.seen = []; s.since = now; }
      if (!s.seen.includes(bad)) {
        s.seen.push(bad);
        if (s.seen.length >= TRIES) {
          s.until = now + Math.min(LOCK * 2 ** s.locks, LOCK_MAX);
          s.locks++;
          s.seen = [];
        }
        await this.st.put('s', s);
        await this.st.setAlarm(Math.max(s.until, now) + FORGET);
      }
    }
    return Response.json({ until: s.until > now ? s.until : 0 });
  }

  async alarm() {
    await this.st.deleteAll();
  }
}

// One home or phone usually has a whole IPv6 /64, so its addresses count as one.
export function network(ip) {
  if (!ip.includes(':')) return ip;
  const v4 = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  const [a, b = ''] = ip.toLowerCase().split('::');
  const head = a.split(':').filter(Boolean);
  const tail = b.split(':').filter(Boolean);
  const all = ip.includes('::') ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail] : head;
  return all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

const recent = new Map(); // address + token mark -> when this answer goes stale
const locked = new Map(); // address -> locked until
const keep = (map, k, v) => { if (map.size > 5000) map.clear(); map.set(k, v); };

const mark = async (s) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode('guard:' + s)))].slice(0, 6).map((x) => x.toString(16).padStart(2, '0')).join('');

function refuse(until) {
  const s = Math.max(1, Math.ceil((until - Date.now()) / 1000));
  return Object.assign(new Error(`too many wrong logins from your network. Try again in ${s < 90 ? s + ' seconds' : Math.ceil(s / 60) + ' minutes'}`), { status: 429, retryAfter: s });
}

// token: what was sent; user: who it belongs to, or null if nobody. Returns user, or throws a 429 while the address is locked.
export async function login(env, ip, token, user) {
  if (!ip || !env.GUARD) return user; // no address: not a request from outside (tests)
  const net = network(ip);
  const key = `${net} ${await mark(token)}`;
  const now = Date.now();
  if (user && recent.get(key) > now) return user; // this address logged in with this token a moment ago
  if (locked.get(net) > now) throw refuse(locked.get(net));
  if (!user && recent.get(key) > now) return null; // already counted
  const r = await env.GUARD.get(env.GUARD.idFromName(net)).fetch('https://do/', { method: 'POST', body: JSON.stringify(user ? {} : { bad: key.split(' ')[1] }) });
  const { until } = await r.json();
  if (until > now) {
    keep(locked, net, until);
    console.warn(`login: ${net} is locked until ${new Date(until).toISOString()}`);
    throw refuse(until);
  }
  keep(recent, key, now + (user ? 10 * 60_000 : 60_000));
  return user;
}
