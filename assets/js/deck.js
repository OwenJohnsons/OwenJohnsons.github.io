// Recent papers deck: flips through the slides written by scripts/update_papers.py.
// Advances every 12 s; pauses on hover, on focus, with the Pause button, and never
// auto-advances for visitors who ask for reduced motion. Without JS every slide shows.
(() => {
  const deck = document.querySelector('[data-deck]');
  if (!deck) return;
  const slides = [...deck.querySelectorAll('.deck__slide')];
  const count = deck.querySelector('[data-deck-count]');
  const pauseBtn = deck.querySelector('[data-deck-pause]');
  if (slides.length < 2) { deck.querySelector('.deck__controls').hidden = true; return; }
  deck.classList.add('is-live');
  const rm = matchMedia('(prefers-reduced-motion: reduce)');
  const s = { i: 0, hover: false, focus: false, held: rm.matches, seen: true };
  let timer = null;

  const show = (i) => {
    s.i = (i + slides.length) % slides.length;
    slides.forEach((el, k) => { el.toggleAttribute('data-hidden', k !== s.i); el.setAttribute('aria-hidden', String(k !== s.i)); });
    count.textContent = `[${s.i + 1}/${slides.length}]`;
  };
  const sync = () => {
    clearInterval(timer);
    const run = s.seen && !s.hover && !s.focus && !s.held;
    if (run) timer = setInterval(() => show(s.i + 1), 12000);
    pauseBtn.textContent = s.held ? 'Play' : 'Pause';
    pauseBtn.setAttribute('aria-pressed', String(s.held));
  };

  deck.querySelector('[data-deck-prev]').addEventListener('click', () => { show(s.i - 1); sync(); });
  deck.querySelector('[data-deck-next]').addEventListener('click', () => { show(s.i + 1); sync(); });
  pauseBtn.addEventListener('click', () => { s.held = !s.held; sync(); });
  deck.addEventListener('pointerenter', () => { s.hover = true; sync(); });
  deck.addEventListener('pointerleave', () => { s.hover = false; sync(); });
  deck.addEventListener('focusin', (e) => { if (!e.target.closest('.deck__controls')) { s.focus = true; sync(); } });
  deck.addEventListener('focusout', () => { s.focus = false; sync(); });
  deck.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight') { show(s.i + 1); sync(); }
    if (e.key === 'ArrowLeft') { show(s.i - 1); sync(); }
  });
  rm.addEventListener('change', () => { s.held = rm.matches; sync(); });
  new IntersectionObserver(([e]) => { s.seen = e.isIntersecting; sync(); }).observe(deck);
  show(0); sync();
})();
