// Which background suits a page, from its title only, never from what is written in it (user) ("Goa trip" -> travel). Used until somebody chooses one (js/background.js).
//
// Every known word in the title gives its background points; the most points win, and in a tie the later word does ("gym
// clothes to buy" is shopping, "home workout" is gym). Words that say what the page is for weigh more than the topic they
// are about. Plurals, spellings that sound the same, and a missing,
// extra or swapped letter in a long word still count. Whole words only: "workshop" and
// "homepage" match nothing. To add a word, put it in a list; leave out words that also mean something in tech or at work.
import { NO_BACKGROUND, TODO_BACKGROUND } from './list.js';

const WORDS = {
  shopping: {
    4: 'buy buying bying bought shop shopping grocery groceries tobuy wishlist',
    2: 'supermarket purchase purchased purchasing restock haul flipkart myntra meesho blinkit zepto instamart errand outfit clothes clothing shoes mall bazaar kirana sabzi',
    1: 'discount cart market sale milk vegetable veggies fruit bread egg dress',
  },
  travel: {
    3: 'trip travel travelling traveling traveler itinerary vacation packing roadtrip getaway backpacking',
    2: 'flight airport airplane passport luggage baggage suitcase hotel hostel resort airbnb tourist tourism holiday honeymoon visa sightseeing cruise voyage yatra goa abroad',
    1: 'tour beach train journey island',
  },
  gym: {
    3: 'gym jym workout',
    2: 'fitness cardio exercise exercising muscle protein dumbbell barbell treadmill squat deadlift yoga pilates bodybuilding weightlifting crossfit zumba diet dieting calorie marathon jogging pushup pullup stretching physique',
    1: 'weight bulking cutting steps healthy',
  },
  mountains: {
    3: 'trek trekking hike hiking hiker mountaineering',
    2: 'mountain camping campsite climbing himalaya himalayan ladakh manali skiing snowboarding outdoors forest jungle waterfall everest wilderness',
    1: 'climb hill nature adventure valley snow camp cliff tent',
  },
  beagle: {
    3: 'beagle',
    2: 'dog doggo doggy puppy pup pooch hound canine pet vet veterinary leash kennel',
    1: 'vaccination grooming treats',
  },
  flowers: {
    2: 'flower floral florist bouquet garden gardening rose tulip orchid sunflower blossom valentine wedding marriage shaadi anniversary birthday bday bridal skincare makeup cosmetics jewellery jewelry perfume plant romantic girly',
    1: 'lily gift love beauty nails mehndi party hairstyle',
  },
  home: {
    2: 'house kitchen bedroom bathroom furniture decor decorating decoration sofa couch curtain apartment chore laundry housekeeping interior homemaking renovation housewarming household cozy ghar',
    1: 'home rent room cleaning landlord maid plumber electrician dishes',
  },
  claude: {
    4: 'claude', // 4: it is about computers anyway
  },
};
// two words together: worth points, or (0) not what the single words say
const PAIRS = {
  'leg day': ['gym', 3], 'push day': ['gym', 3], 'pull day': ['gym', 3], 'chest day': ['gym', 3], 'rest day': ['gym', 2],
  'self care': ['flowers', 2], 'date night': ['flowers', 2], 'new flat': ['home', 2],
  'weight loss': ['gym', 3], 'lose weight': ['gym', 3], 'get fit': ['gym', 3], 'living room': ['home', 2], 'hill station': ['mountains', 3], 'road trip': ['travel', 3], 'pack bag': ['travel', 3],
  'wish list': ['shopping', 4], 'to order': ['shopping', 3], 'things get': ['shopping', 3], 'stuff get': ['shopping', 3], 'must have': ['shopping', 2], 'stock market': 0, 'third party': 0, 'open house': 0, 'white house': 0,
  'random forest': 0, 'cruise control': 0, 'muscle memory': 0, 'visa card': 0, 'pet peeve': 0, 'home row': 0, 'home key': 0, 'home button': 0,
  'home page': 0, 'home server': 0, 'home screen': 0, 'home assistant': 0, 'home directory': 0, 'home lab': 0, 'home folder': 0, 'home office': 0,
  'chat room': 0, 'room id': 0, 'meeting room': 0, 'data cleaning': 0, 'cleaning script': 0, 'font weight': 0, 'line weight': 0, 'model weight': 0,
  'packing algorithm': 0, 'bin packing': 0, 'app shop': 0, 'power plant': 0, 'round trip': 0, 'decision tree': 0,
};

// a title about computers or work is seldom about the thing itself ("hotel booking api", "pet project website"): these count
// against a match, so only a clear one ("buy a new server") is left
const WORK = new Set(('api app bug bugs fix code coding script scripts server servers website webpage site config database db sql docker git github deploy error errors feature features ' +
  'function class component css html javascript js python java linux windows powershell bash network algorithm dataset data model theme plugin module package library framework backend frontend ' +
  'project client meeting sprint release ticket roadmap agenda invoice report math maths physics chemistry exam interview').split(' '));
const ENOUGH = 2; // points a background needs: one clear word, or two weak hints that agree

const known = new Map();
for (const [bg, lists] of Object.entries(WORDS)) for (const [n, list] of Object.entries(lists)) for (const w of list.split(' ')) known.set(w, [bg, Number(n)]);
const long = [...known.keys()].filter((w) => w.length >= 6 && known.get(w)[1] >= 2);

const singular = (w) => [w, w.replace(/ies$/, 'y'), w.replace(/es$/, ''), w.replace(/s$/, '')];
// b is a with one letter missing or two neighbours swapped ("shoping", "wrokout"); another letter is another word ("shipping")
function slip(a, b) {
  if (a[0] !== b[0] || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
// the same sound spelled another way: "kichen", "excersize", "beegle". Single vowels stay as they are, so "shipping" is not
// "shopping"; and "flour" is not "flower"
const sound = (w) => w.replace(/[st]ion$/, 'shn').replace(/tch/g, 'ch').replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/x(?!c)/g, 'ks').replace(/xc?/g, 'ks').replace(/c(?=[eiy])/g, 's').replace(/c(?!h)/g, 'k')
  .replace(/z/g, 's').replace(/ee|ea|ie|ei|y/g, 'i').replace(/ou|oo/g, 'u').replace(/(.)\1+/g, '$1').replace(/(?<=s)e$/, '');
const sounds = new Map();
for (const [w, m] of known) if (w.length >= 5 && m[1] >= 2 && !sounds.has(sound(w))) sounds.set(sound(w), m);
// anything with these inside is shopping, also when written as one word: "tobuylist", "buylist", "shoppinglist", "grocerylist"
const BUY = /buy|shopping|grocer/;
function meaning(w) {
  if (BUY.test(w)) return known.get('buy');
  for (const s of singular(w)) if (known.has(s)) return known.get(s);
  if (w.length < 5) return null;
  for (const s of singular(w)) if (sounds.has(sound(s))) return sounds.get(sound(s));
  if (w.length < 6) return null;
  const near = long.find((k) => slip(k, w) || slip(k, w.replace(/s$/, '')));
  return near ? known.get(near) : null;
}

export function matchTitle(title) {
  // "GoaTrip_2026", "goa-trip" and "Goa trip!" are all: goa trip
  const words = String(title || '').slice(0, 200).replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2').toLowerCase().replace(/['’]s\b/g, '').match(/\p{L}+/gu) || [];
  for (let i = 1; i < words.length - 1; i++) if (words[i] === 'to' && words[i + 1] === 'get') words.splice(i, 1); // "things to get"
  if (words.length === 1 && singular(words[0]).includes('home')) return 'home';
  const work = words.some((w) => WORK.has(w)) ? 2 : 0;
  const points = {};
  let best = null;
  const give = (bg, n) => { points[bg] = (points[bg] || 0) + n; if (!best || points[bg] >= points[best]) best = bg; };
  for (let i = 0; i < words.length; i++) {
    const next = words[i + 1];
    const pair = next && (PAIRS[`${words[i]} ${next}`] ?? PAIRS[`${words[i]} ${next.replace(/s$/, '')}`]);
    if (pair !== undefined && pair !== '') { if (pair) give(...pair); i++; continue; }
    const m = meaning(words[i]);
    if (m) give(...m);
  }
  return best && points[best] - work >= ENOUGH ? best : null; // better no background than a far-fetched one (user)
}

export const defaultBackground = (title, todo) => matchTitle(title) || (todo ? TODO_BACKGROUND : NO_BACKGROUND);
