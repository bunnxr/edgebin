// Page backgrounds, for the `background` command. Used by the browser, the Worker (it only accepts these ids) and
// build.mjs (it writes the css).
//
// To add one: make a folder here named after its id, with four pictures in it
//   wide-dark.svg   wide-light.svg    computer screens, Dark and Paper theme (1600 x 900)
//   tall-dark.svg   tall-light.svg    phones (400 x 860)
// drawn from the bottom edge up (the top is cut off first), and add a line to the list. Nothing else to change.
// (words that make a page use it by itself go in titles.js.)
// Keep them faint, still and colourless. The OLED theme never shows a background.
export const BACKGROUNDS = [
  { id: 'paper-pencil', name: 'Pencil', desc: 'a pencil drawing a line' },
  { id: 'flowers', name: 'Flowers', desc: 'one blossom, a tulip and two petals' },
  { id: 'home', name: 'Home', desc: 'a quiet living room with a sofa and a plant' },
  { id: 'shopping', name: 'Shopping', desc: 'two paper bags, one with groceries' },
  { id: 'travel', name: 'Travel', desc: 'a suitcase, packed and ready' },
  { id: 'gym', name: 'Gym', desc: 'a dumbbell and a water bottle' },
  { id: 'mountains', name: 'Mountains', desc: '3D peaks with light from one side' },
  { id: 'beagle', name: 'Beagle', desc: 'a beagle, sitting and looking at you' },
  { id: 'claude', name: 'Claude Code', desc: 'its little pixel creature' },
];

export const NO_BACKGROUND = 'none';
export const TODO_BACKGROUND = 'paper-pencil'; // to-do pages have this one until you choose another (other pages have none)
export const validBackground = (id) => id === NO_BACKGROUND || BACKGROUNDS.some((b) => b.id === id);
