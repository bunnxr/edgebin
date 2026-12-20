// Smooth reordering: run a change that moves lines around, and glide every line that moved from where
// it was to where it is now (the "FLIP" trick). New lines fade in. Skipped for people who asked their
// system for less motion, and for very long notes.
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function flip(container, change, ms = 220) {
  const kids = [...container.children];
  if (reducedMotion() || kids.length > 500 || document.hidden) return change();
  const before = new Map(kids.map((k) => [k, k.getBoundingClientRect().top]));
  change();
  const moved = [];
  for (const k of container.children) {
    const was = before.get(k);
    if (was == null) { k.classList.add('enter'); setTimeout(() => k.classList.remove('enter'), ms + 40); continue; }
    const dy = was - k.getBoundingClientRect().top;
    if (Math.abs(dy) < 1) continue;
    k.style.transition = 'none';
    k.style.transform = `translateY(${dy}px)`;
    moved.push(k);
  }
  if (!moved.length) return;
  container.getBoundingClientRect(); // commit the starting positions
  for (const k of moved) { k.style.transition = `transform ${ms}ms var(--ease, ease)`; k.style.transform = ''; }
  setTimeout(() => { for (const k of moved) k.style.transition = ''; }, ms + 40);
}
