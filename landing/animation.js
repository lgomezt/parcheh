// The complete page is the fallback for reduced motion, slow assets and disabled JS.
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const root = document.documentElement;
const $ = selector => document.querySelector(selector);
const canAnimate = 'animate' in Element.prototype && location.hash !== '#install';
if (canAnimate && !motion.matches) root.classList.add('preparing');
const reveal = () => root.classList.remove('preparing');
const deadline = setTimeout(reveal, 1800);

function enableCopy() {
  const copy = $('.copy');
  const prompt = $('.prompt');
  const status = $('[role=status]');
  let timer;
  copy.hidden = false;
  copy.onclick = async () => {
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(prompt.textContent);
      copy.classList.add('done');
      copy.querySelector('span').textContent = 'Copied';
      status.textContent = 'Prompt copied';
    } catch {
      const range = document.createRange();
      range.selectNodeContents(prompt);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      status.textContent = 'Select Copy from your device’s menu.';
    }
    timer = setTimeout(() => {
      copy.classList.remove('done');
      copy.querySelector('span').textContent = 'Copy';
      status.textContent = '';
    }, 2600);
  };
}

// All tracks share a start time. The unanimated page is also the final frame.
const introEnd = 7600;
const demoStart = 9360;
const duration = 26900;
const ease = 'cubic-bezier(.42,0,.22,1)';
function choreography() {
  const main = $('main').getBoundingClientRect();
  const point = (selector, x = .5, y = .5) => {
    const box = $(selector).getBoundingClientRect();
    return [box.left - main.left + x * box.width, box.top - main.top + y * box.height];
  };
  const phone = getComputedStyle($('.tagline span')).display === 'block';
  const tracks = [];
  function track(selector, frames) {
    // Without endpoints the browser interpolates from/to the unanimated page.
    if (frames[0][0] > 0) frames.unshift([0, frames[0][1]]);
    if (frames.at(-1)[0] < duration) frames.push([duration, frames.at(-1)[1]]);
    const animation = $(selector).animate(frames.map(([time, style, easing = ease]) =>
      ({ offset: time / duration, easing, ...style })), { duration, fill: 'both' });
    tracks.push(animation);
  }
  function fade(selector, ...keys) {
    track(selector, keys.map(([t, opacity]) => [t, { opacity }]));
  }
  function show(selector, start, end) {
    fade(selector, [0, 0], [start, 0], [start + 240, 1], [end, 1], [end + 200, 0]);
  }
  function move(selector, keys) {
    track(selector, keys.map(([time, [x, y], easing]) =>
      [time, { transform: `translate(${x}px,${y}px)` }, easing]));
  }
  // Measure actual glyphs so the typing never changes line wrapping or kerning.
  function type(selector, start, end, name) {
    const element = $(selector);
    const box = element.getBoundingClientRect();
    const range = document.createRange();
    range.setStart(element.firstChild, 0);
    const clips = [];
    const positions = [];
    for (let i = 0; i <= element.textContent.length; i++) {
      range.setEnd(element.firstChild, i);
      const x = i === 0 ? 0 : range.getBoundingClientRect().right - box.left;
      const t = start + (end - start) * i / element.textContent.length;
      // Keep the reveal relative to the word when a preview is scaled or resized.
      const right = i === element.textContent.length ? '-8%' : (100 * (1 - x / box.width)) + '%';
      clips.push([t, { opacity: i === 0 ? 0 : 1, clipPath: `inset(-8% ${right} -8% -8%)` }, 'steps(1,end)']);
      positions.push([t, [box.left - main.left + x, box.top - main.top]]);
    }
    track(selector, clips);
    const caret = '.' + name + '-caret';
    $(caret).style.height = box.height + 'px';
    move(caret, positions.map(([t, p]) => [t, p, 'steps(1,end)']));
    fade(caret, [start - 60, 0], [start, 1], [end, 1], [end + 90, 0]);
    return positions.map(([t, [x, y]]) => [t, [x, y + .88 * box.height], 'linear']);
  }

  const word = type('.word', 1920, 3500, 'word');
  const unlock = type('.tagline span:first-child', 4100, 4940, 'first');
  const collaboration = type('.tagline span:last-child', 5060, 6620, 'last');

  // Pin each paper piece to the tip of its cursor, including during the tilt.
  function carry(selector, x, y, dx, dy, angle) {
    const size = $('.mark').getBoundingClientRect().width;
    const [endX, endY] = point('.mark', x, y);
    const offsetX = dx * size;
    const offsetY = dy * size;
    $(selector).style.transformOrigin = `${x * 100}% ${y * 100}%`;
    track(selector, [
      [300, { transform: `translate(${offsetX}px, ${offsetY}px) rotate(${angle}deg)` }],
      [1500, { transform: 'translate(0px, 0px) rotate(0deg)' }],
    ]);
    fade(selector, [0, 0], [300, 1]);
    return [[300, [endX + offsetX, endY + offsetY]], [1500, [endX, endY]], [1730, [endX, endY]]];
  }
  const blue = carry('.blue', .24, .35, phone ? -.25 : -1.25, phone ? -.36 : -.14, -14);
  const coral = carry('.coral', .70, .74, 1.45, 1.25, 17);

  // Use the exact same endpoints and easing for the drag and the pointer.
  const corner = point('.demo', .02, .05);
  const far = point('.demo', .98, .96);
  const near = [corner[0] + (far[0] - corner[0]) * (phone ? .36 : .16), corner[1] + 30];
  const box = ([x, y]) => ({ width: x - corner[0] + 'px', height: y - corner[1] + 'px' });
  move('.outline', [[0, corner]]);
  track('.outline', [[1940, box(near)], [4340, box(far)]]);
  show('.outline', 1620, 4640);
  // Mohammad pulls the sea out of the right edge of his new frame.
  const waveStart = 4780;
  const waveEnd = 6360;
  const edge = phone ? .92 : 1;
  const shore = phone ? .32 : .18;
  fade('.scene', [waveStart, 0], [waveStart + 160, 1]);
  track('.scene', [
    [waveStart, { clipPath: `inset(0 0 0 ${edge * 100}%)` }],
    [waveEnd, { clipPath: `inset(0 0 0 ${shore * 100}%)` }, 'ease-out'],
    [waveEnd + 440, { clipPath: 'inset(0 0 0 0%)' }],
  ]);
  fade('.playback', [5800, 0], [6520, 1]);
  fade('.setup p', [4920, 0], [5640, 1]);
  fade('.field', [4780, 0], [5240, 1]);
  track('.prompt', [
    [4820, { clipPath: 'inset(0 100% 0 0)' }, 'steps(28)'],
    [6440, { clipPath: 'inset(0 0% 0 0)' }],
  ]);
  fade('.copy', [6560, 0], [7100, 1]);

  // Change apps every 1.4 seconds without moving the instruction or the copy field.
  const enter = { opacity: 0, transform: 'translateY(30%) rotate(25deg)' };
  const still = { opacity: 1, transform: 'none' };
  const exit = { opacity: 0, transform: 'translateY(-30%) rotate(-25deg)' };
  const apps = ['.codex', '.claude-code', '.antigravity'];
  const marks = apps.map((_, i) => [[0, i === 0 ? still : enter]]);
  for (let i = 0; i < 15; i++) {
    const time = 6400 + i * 1400;
    marks[i % apps.length].push([time, still], [time + 280, exit]);
    marks[(i + 1) % apps.length].push([time, enter], [time + 280, still]);
  }
  apps.forEach((app, i) => track(app, marks[i]));

  show('.start', demoStart, 11800);
  show('.invite', 12200, 15500);
  show('.arc', 12800, 15500);
  show('.join', 13200, 15500);
  show('.sail', 16100, 19100);
  show('.sunset', 16600, 20300);
  show('.flock', 20900, 23600);
  fade('.boat', [18100, 0], [19000, 1]);
  fade('.sun', [19600, 0], [20600, 1]);
  fade('.gulls', [23200, 0], [24200, 1]);

  const at = (t, selector, x, y) => [t, point(selector, x, y)];
  const hold = (start, stop, target) => [[start, target], [stop, target]];
  move('.lucas', [
    ...blue, at(2840, '.mark', .24, .35),
    ...unlock, ...collaboration,
    at(7350, '.scene', .60, .38), at(8250, '.scene', .32, .48),
    at(9600, '.scene', .50, .72), at(11900, '.scene', .56, .77),
    ...hold(13600, 15000, point('.join', .24, .93)),
    ...hold(16400, 18000, point('.sail', .68, .93)),
    at(19200, '.scene', .47, .42), at(20500, '.scene', .57, .50),
    ...hold(21300, 23000, point('.flock', .68, .92)),
    at(24000, '.scene', .32, .36), at(24900, '.scene', .58, .53),
    at(26700, '.scene', .55, .44),
  ]);
  move('.edith', [
    ...coral, ...word,
    at(4200, '.demo', phone ? .04 : -.06, .46),
    at(4820, '.prompt', 0, 1), ...hold(6280, 7120, point('.prompt', phone ? .43 : .78, 1)),
    at(7660, '.tagline', .68, .25), at(8900, '.scene', .68, .5), at(10700, '.scene', .67, .66),
    ...hold(13700, 15200, point('.join', .71, .93)),
    ...hold(17100, 19400, point('.sunset', .38, .94)),
    at(20600, '.scene', .77, .38), at(22500, '.scene', .72, .49),
    at(26000, '.scene', .78, .42),
  ]);
  move('.mohammad', [
    at(1200, '.demo', .5, .65), [1940, near], [4340, far],
    at(waveStart, '.scene', edge, .71), at(waveEnd, '.scene', shore, .71),
    at(7440, '.scene', shore, .78), at(8850, '.scene', .34, .62),
    ...hold(9700, 11600, point('.start', .48, .92)),
    ...hold(12700, 14900, point('.invite', .72, .88)),
    at(16000, '.scene', .36, .73), at(17800, '.scene', .33, .66),
    at(19500, '.scene', .36, .74), at(21200, '.scene', .34, .67),
    at(23000, '.scene', .37, .75), at(24800, '.scene', .33, .66),
    at(26500, '.scene', .34, .72),
  ]);
  for (const selector of ['.lucas', '.edith', '.mohammad']) {
    const arrival = selector === '.mohammad' ? 1200 : 0;
    fade(selector, [arrival, 0], [arrival + 300, 1], [25800, 1], [duration, 0]);
  }
  return tracks;
}

function animateDemo() {
  const control = $('.playback');
  const page = $('main');
  let tracks = [];
  let paused = false;

  function finish() {
    for (const animation of tracks) animation.cancel();
    tracks = [];
    paused = false;
    control.classList.remove('paused');
    control.classList.add('finished');
    control.setAttribute('aria-label', 'Replay animation');
  }

  function seek(time) {
    const startTime = document.timeline.currentTime - time;
    for (const animation of tracks) {
      if (paused) {
        animation.pause();
        animation.currentTime = time;
      } else {
        animation.startTime = startTime;
      }
    }
  }
  function rebuild() {
    const time = tracks[0]?.currentTime ?? 0;
    for (const animation of tracks) animation.cancel();
    tracks = choreography();
    tracks[0].onfinish = finish;
    seek(time);
  }
  function setPaused(value) {
    paused = value;
    control.classList.toggle('paused', paused);
    control.setAttribute('aria-label', paused ? 'Play animation' : 'Pause animation');
    // Pin the frame on pause too. WebKit can otherwise rewind to the last resize.
    seek(tracks[0].currentTime);
  }
  function finishIntro(event) {
    if (!control.contains(event.target) && tracks[0]?.currentTime < introEnd) seek(25200);
  }
  function start() {
    control.classList.remove('finished', 'paused');
    control.setAttribute('aria-label', 'Pause animation');
    rebuild();
  }
  control.hidden = false;
  control.onclick = () => tracks.length ? setPaused(!paused) : start();
  page.addEventListener('pointerdown', finishIntro);
  page.addEventListener('focusin', finishIntro);
  motion.onchange = event => {
    if (event.matches) finish();
  };
  new ResizeObserver(() => {
    if (tracks.length) rebuild();
  }).observe(page);
  if (motion.matches) {
    control.classList.add('paused');
    control.setAttribute('aria-label', 'Play animation');
  } else {
    start();
  }
}

document.addEventListener('DOMContentLoaded', async () => {
  enableCopy();
  if (!canAnimate) return reveal();
  try {
    await Promise.all([document.fonts.ready, ...Array.from(document.images, img => img.decode())]);
    if (!root.classList.contains('preparing') && !motion.matches) return;
    animateDemo();
  } finally {
    clearTimeout(deadline);
    reveal();
  }
});
