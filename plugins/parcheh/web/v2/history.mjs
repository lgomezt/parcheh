const icon = (k, s = 17) => {
  const paths = {
    close: 'M6 6l12 12M6 18 18 6',
    back: 'M20 12H4m7-7-7 7 7 7',
    arrow: 'M9 5l7 7-7 7',
    down: 'M6 9l6 6 6-6',
    up: 'M6 15l6-6 6 6',
    history: 'M3 4v5h5M3.4 8.6A9 9 0 1 1 4 16M12 7v5l3 2',
    invite: 'M14 7h2.5a5 5 0 1 1 0 10H14M10 17H7.5a5 5 0 0 1 0-10H10M7.5 12h9',
    people:
      'M8 11a3.5 3.5 0 1 1 0-7a3.5 3.5 0 1 1 0 7ZM2 20v-1a6 5 0 0 1 12 0v1M15 4a3.5 3.5 0 0 1 0 7M17 14q5 1 5 6',
    check: 'M4 12l5 5L20 6',
    star: 'M12 2.5l3 6 6.5 1-4.8 4.7 1.2 6.6-5.9-3.2-5.9 3.2 1.2-6.6-4.8-4.7 6.5-1Z',
    next: 'M4 12h16m-6-6 6 6-6 6',
  };
  return (
    '<svg width="' +
    s +
    '" height="' +
    s +
    '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' +
    paths[k] +
    '"/></svg>'
  );
};

const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const button = (action, content, cls = '', label = '', attrs = '') =>
  '<button type="button" data-action="' +
  action +
  '" class="' +
  cls +
  '" ' +
  (label ? 'aria-label="' + escape(label) + '"' : '') +
  ' ' +
  attrs +
  '>' +
  content +
  '</button>';
const shot = (rev, cls = '') =>
  '<span aria-hidden="true" data-shot="' + rev + '" class="shot ' + cls + '">' + icon('history') + '</span>';
const time = (at) =>
  new Date(at).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
const colors = ['#32688c', '#b44936', '#665496', '#087265', '#855a29', '#98435f'];

function avatar(name) {
  const index = Array.from(name).reduce((sum, c) => (sum * 31 + c.codePointAt(0)) % colors.length, 0);
  return (
    '<span class="av" aria-hidden="true" style="background:' +
    colors[index] +
    '">' +
    escape(Array.from(name)[0].toLocaleUpperCase()) +
    '</span>'
  );
}

// Parse in a detached template, then render only static elements in an opaque,
// scriptless frame. Never read the running project or its form values.
function thumbnail(html) {
  const template = document.createElement('template');
  template.innerHTML = html;
  const tags = new Set(
    'style div main section article aside header footer nav h1 h2 h3 h4 p span b i em strong small label button output ul ol li pre code br hr table thead tbody tr th td a figure figcaption'.split(
      ' ',
    ),
  );
  for (const el of template.content.querySelectorAll('*')) {
    if (!tags.has(el.localName) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      el.remove();
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      if (!['class', 'style', 'id'].includes(attr.name)) el.removeAttribute(attr.name);
    }
  }
  const frame = document.createElement('iframe');
  frame.tabIndex = -1;
  frame.inert = true;
  frame.setAttribute('sandbox', '');
  frame.referrerPolicy = 'no-referrer';
  frame.srcdoc =
    "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'\"><style>*{animation:none!important;transition:none!important}body{overflow:hidden}</style>" +
    template.innerHTML;
  return frame;
}

// Multiple publications answering one message count once. The first save of
// that message carries the model's decision about the preceding message.
export function groupVersions(data) {
  const roots = new Set(data.versions.filter((v) => v.line === v.rev).map((v) => v.parent));
  const visible = new Set([...roots, ...data.people.map((p) => p.rev)]);
  const groups = [],
    last = new Map();
  for (const item of data.versions.toReversed()) {
    const group = last.get(item.line),
      newer = group?.at(-1);
    const adjacent = newer && item.parent && !visible.has(item.rev) && !item.source &&
      !newer.source && newer.parent === item.rev && newer.actor === item.actor;
    if (adjacent && newer.sameRequest) {
      (newer.earlier ??= []).push(item);
      newer.parent = item.parent;
      newer.related = item.related;
      newer.sameRequest = item.sameRequest;
    } else if (adjacent && newer.related === true) {
      group.push({...item});
    } else {
      last.set(item.line, [{...item}]);
      groups.push(last.get(item.line));
    }
  }
  return groups.sort(
    ([a], [b]) =>
      Number(b.rev === data.main) - Number(a.rev === data.main) ||
      Number(data.heads.includes(b.rev)) - Number(data.heads.includes(a.rev)) ||
      b.rev - a.rev,
  );
}

function rail(root) {
  const feed = root.querySelector('.feed');
  if (!feed) return;
  const svg = feed.querySelector('.rail');
  const nodes = [...feed.querySelectorAll('.item')];
  const rows = new Map(nodes.map((e) => [Number(e.dataset.rev), e]));
  const y = (e) => e.offsetTop + e.offsetHeight / 2;
  const x = (e) => Number(e.dataset.lane);
  const line = (d, c) =>
    '<path d="' + d + '" fill="none" stroke="' + c + '" stroke-width="1.7" stroke-linecap="round"/>';
  let paths = '',
    dots = '';
  svg.setAttribute('height', feed.lastElementChild.offsetTop + feed.lastElementChild.offsetHeight);
  for (const e of nodes) {
    const parent = rows.get(Number(e.dataset.parent)),
      a = x(e),
      b = y(e);
    const active = e.querySelector('.here'),
      color = active ? '#32688c' : '#819cb0';
    if (parent) {
      const dx = x(parent),
        dy = y(parent),
        bend = Math.min(32, Math.abs(b - dy) * 0.55) * Math.sign(dy - b);
      paths += line('M' + a + ' ' + b + 'V' + (dy - bend) + 'Q' + a + ' ' + dy + ' ' + dx + ' ' + dy, color);
    }
    paths += line('M' + a + ' ' + b + 'H31', color);
    dots +=
      '<circle cx="' +
      a +
      '" cy="' +
      b +
      '" r="4.5" stroke="' +
      color +
      '" stroke-width="1.9" fill="' +
      (active ? color : '#f6fbfe') +
      '"/>';
    if (active) dots += '<circle cx="' + a + '" cy="' + b + '" r="2" fill="white"/>';
  }
  svg.innerHTML = paths + dots;
}

function historyMarkup(data, expanded, mode, target) {
  const versions = new Map(data.versions.map((v) => [v.rev, v]));
  const here = data.here,
    main = data.main;
  const people = (rev) => data.people.filter((p) => p.rev === rev);
  const presence = (rev) =>
    people(rev)
      .map((p) => '<span class="who">' + avatar(p.name) + escape(p.self ? 'You' : p.name) + '</span>')
      .join('');
  const title = (v) =>
    v.title ||
    (v.recovered && 'Offline changes') ||
    (v.source
      ? versions.get(v.source)?.title || 'Restored version'
      : !v.parent
        ? 'Started the project'
        : 'Updated ' + v.count + (v.count === 1 ? ' file' : ' files'));
  const name = (rev) => title(versions.get(rev));
  const badge = (rev) => rev === main
    ? '<span class="versionBadge">' + (data.local ? 'Latest' : icon('star', 11) + 'Main') + '</span>'
    : '';
  const groups = groupVersions(data);
  const dock =
    '<div class="glass dock"><span class="cap">' +
    people(here)
      .slice(0, 3)
      .map((p) => avatar(p.name))
      .join('') +
    '</span><strong>' +
    escape(name(here)) +
    '</strong>' +
    badge(here) +
    (here === main ? '' : button('main', icon('back', 14) + (data.local ? 'Back to latest' : 'Back to Main'), 'return')) +
    '</div>';
  if (mode === 'confirm') {
    const compare = (rev, label) => '<div>' + shot(rev) + '<b class="miniLabel">' + escape(label) + '</b></div>';
    return (
      '<div class="panel confirm"><h3>Make this Main?</h3><div class="beforeAfter">' +
      compare(main, 'Main now') +
      icon('next', 19) +
      compare(here, name(here)) +
      '</div><p>Everyone on Main will see this version. The previous Main stays in Changes history. Other versions stay as they are.</p>' +
      '<div class="buttons">' +
      button('menu', 'Cancel', 'cancel') +
      button('promote', 'Make this Main', 'cta') +
      '</div></div>'
    );
  }
  if (mode === 'detail') {
    const v = versions.get(target);
    const earlier = groups.flat().find(change => change.rev === target)?.earlier;
    const old = !data.heads.includes(target),
      visitor = people(target)[0];
    const label =
      target === here
        ? 'Continue here'
        : target === main
          ? (data.local ? 'Go to latest' : 'Go to Main')
          : old
            ? 'Try this version'
            : visitor
              ? 'Join ' + visitor.name
              : 'Open this version';
    const hint = data.local ? 'Saved on this computer.' : old
      ? 'Your first project edit starts a separate version.'
      : target === main
        ? 'Everyone on Main sees your edits.'
        : 'Edits here stay separate from Main.';
    return (
      dock +
      '<div class="panel detail"><div class="head">' +
      button('history', icon('back'), 'ico', 'Back to Changes history') +
      avatar(v.actor) +
      escape(v.actor) +
      badge(target) +
      '<time>' +
      escape(time(v.at)) +
      '</time>' +
      button('close', icon('close'), 'ico', 'Close') +
      '</div>' +
      shot(target, 'large') +
      '<h3>' +
      escape(title(v)) +
      '</h3>' +
      (v.summary && v.summary !== title(v) ? '<p>' + escape(v.summary) + '</p>' : '') +
      (earlier ? '<details class="earlier"><summary>Earlier saves for this change</summary>' +
        earlier.map(save => button('pick-' + save.rev, '<time>' + escape(time(save.at)) + '</time>' +
          escape(title(save)) + icon('arrow', 13),
          'attempt', 'Open earlier save ' + title(save) + ' at ' + time(save.at))).join('') + '</details>' : '') +
      (v.recovered && v.rev === v.line ? '<p>Shared after reconnecting. Main kept its changes.</p>' : '') +
      (v.source ? '<p>Made this version Main.</p>' : '') +
      '<div class="line">' +
      (visitor ? presence(target) + '<span>here now</span>' : icon('people', 16) + 'Nobody here right now') +
      '</div>' +
      button('visit', escape(label) + icon('arrow', 15), 'cta wide') +
      '<span class="fine">' +
      hint +
      '</span></div>'
    );
  }
  const lanes = new Map([[0, 8]]);
  const feed = groups
    .map((group) => {
      const v = group[0],
        rev = v.rev,
        grouped = group.length > 1,
        open = expanded.has(rev);
      if (!lanes.has(v.line)) lanes.set(v.line, 16 + ((lanes.size - 1) % 3) * 6);
      const heading = title(group.at(-1)),
        who = presence(rev);
      const words =
        '<span class="words"><span class="rowTitle">' +
        '<span>' + escape(heading) + '</span>' +
        badge(rev) +
        icon('arrow', 15) +
        '</span>' +
        '<span class="by">' +
        avatar(v.actor) +
        escape(v.actor) +
        ' · ' +
        escape(time(v.at)) +
        '</span>' +
        (who ? '<span class="people">' + who + '</span>' : '') +
        '</span>';
      const count = grouped
        ? button(
            'fold-' + rev,
            group.length + ' changes ' + icon(open ? 'up' : 'down', 14),
            'count',
            '',
            'aria-expanded="' + open + '"',
          )
        : '';
      const list =
        grouped && open
          ? '<div class="set">' +
            group
              .map((save) =>
                button(
                  'pick-' + save.rev,
                  '<time>' +
                    escape(time(save.at)) +
                    '</time><span>' +
                    escape(title(save)) +
                    '</span>' +
                    icon('arrow', 13),
                  'attempt',
                ),
              )
              .join('') +
            '</div>'
          : '';
      return (
        '<div class="item ' +
        (grouped ? 'group' : '') +
        '" data-rev="' +
        rev +
        '" data-lane="' +
        lanes.get(v.line) +
        '" data-parent="' +
        (group.at(-1).parent || 0) +
        '">' +
        button(
          'pick-' + rev,
          shot(rev, grouped ? 'stack' : '') + words,
          'row' + (rev === here ? ' here' : ''),
          'Open ' + heading + ' by ' + v.actor + (rev === main ? (data.local ? ', latest' : ', Main') : ''),
        ) +
        count +
        '</div>' +
        list
      );
    })
    .join('');
  return (
    dock +
    '<div class="panel changes"><div class="head">' +
    icon('history', 21) +
    '<b>Changes history</b>' +
    button('close', icon('close'), 'ico', 'Close Changes history') +
    '</div><div class="feed"><svg class="rail" aria-hidden="true"></svg>' +
    feed +
    '</div></div>'
  );
}

function movable(root, toggle, close) {
  const orb = root.querySelector('#orb'),
    frame = document.querySelector('iframe'),
    scene = root.querySelector('#scene');
  // The resting point is proportional to the usable area. At least one
  // coordinate is always 0 or 1, even after rotating or resizing the window.
  let anchor = {x:1, y:1}, drag, moved = false, snap;
  const clamp = (n, max, inset = 6) => Math.max(inset, Math.min(n, max - inset));
  function bounds() {
    const gap = Math.max(0, Math.min(18, (Math.min(innerWidth, innerHeight) - 52) / 2));
    return {gap, width:innerWidth - 52 - 2*gap, height:innerHeight - 52 - 2*gap};
  }
  function nearest(x, y) {
    const {gap, width, height} = bounds();
    const dx = Math.min(x - gap, gap + width - x);
    const dy = Math.min(y - gap, gap + height - y);
    // Near a corner let both edges attract the button.
    return {
      x: dx <= dy || dx <= 32 ? Number(x > gap + width/2) : (x - gap) / width,
      y: dy < dx || dy <= 32 ? Number(y > gap + height/2) : (y - gap) / height,
    };
  }
  function place() {
    const w = innerWidth, h = innerHeight;
    const {gap, width, height} = bounds();
    const x = Math.round(gap + width * anchor.x), y = Math.round(gap + height * anchor.y);
    function put(el, x, y) {
      el.style.left = clamp(x, w - el.offsetWidth) + 'px';
      el.style.top = clamp(y, h - el.offsetHeight) + 'px';
      el.style.right = el.style.bottom = 'auto';
    }
    put(orb, x, y);
    const panel = root.querySelector('.panel'), dock = root.querySelector('.dock');
    if (panel) {
      // Fit the controls around the chosen edge without displacing the mark.
      const left = x + 26 > w / 2, above = y + 26 > h / 2;
      const across = (left ? x : w - x - 52) - 16;
      const vertical = (above ? y : h - y - 52) - 16;
      const stack = dock && dock.offsetWidth > across;
      const row = dock ? dock.offsetHeight + 9 : 0;
      panel.style.maxHeight = '';
      const beside = panel.offsetHeight > vertical && across >= panel.offsetWidth;
      const limit = beside ? h - 12 - row : vertical - (stack ? row : 0);
      panel.style.maxHeight = Math.max(0, limit) + 'px';
      const pw = panel.offsetWidth, ph = panel.offsetHeight;
      if (beside) {
        const px = left ? x - pw - 10 : x + 62;
        const py = clamp(y + 26 - (ph + row) / 2, h - ph - row);
        put(panel, px, py);
        if (dock) put(dock, left ? x - dock.offsetWidth - 10 : px, py + ph + 9);
      } else {
        const offset = stack ? row : 0;
        put(panel, left ? x + 52 - pw : x, above ? y - ph - 10 - offset : y + 62 + offset);
        if (dock) {
          if (stack) put(dock, x + 26 - dock.offsetWidth / 2, above ? y - row : y + 61);
          else put(dock, left ? x - dock.offsetWidth - 9 : x + 61, y + 4);
        }
      }
    }
    const status = root.querySelector('#status');
    put(status, x + 52 - status.offsetWidth, y > 60 ? y - status.offsetHeight - 9 : y + 60);
    rail(root);
  }
  function interrupt() {
    snap?.cancel();
    snap = undefined;
    orb.classList.remove('settling');
  }
  orb.onpointerdown = (e) => {
    if (!e.isPrimary || e.button !== 0 || drag) return;
    const {left, top} = orb.getBoundingClientRect();
    interrupt();
    drag = {id:e.pointerId, x:e.clientX, y:e.clientY, left, top,
      originX:orb.offsetLeft, originY:orb.offsetTop, events:frame.style.pointerEvents};
    moved = false;
    orb.setPointerCapture(e.pointerId);
    frame.style.pointerEvents = 'none';
  };
  orb.onpointermove = (e) => {
    if (e.pointerId !== drag?.id) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) <= 4) return;
    if (!moved) scene.classList.add('moving');
    moved = true;
    drag.toX = clamp(drag.left + dx, innerWidth - 52);
    drag.toY = clamp(drag.top + dy, innerHeight - 52);
    orb.style.transform = 'translate3d(' + (drag.toX - drag.originX) + 'px,' + (drag.toY - drag.originY) + 'px,0)';
  };
  function end(e) {
    if (!drag || (e.pointerId !== undefined && drag.id !== e.pointerId)) return;
    const {events, toX, toY} = drag;
    drag = undefined;
    frame.style.pointerEvents = events;
    orb.style.transform = '';
    scene.classList.remove('moving');
    if (!moved) return;
    anchor = nearest(toX, toY);
    close();
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const dx = toX - orb.offsetLeft, dy = toY - orb.offsetTop;
    if (Math.hypot(dx,dy) < 1) return;
    orb.classList.add('settling');
    snap = orb.animate([{transform:'translate3d(' + dx + 'px,' + dy + 'px,0)'}, {transform:'none'}],
      {duration:220, easing:'cubic-bezier(.2,.85,.3,1)'});
    snap.onfinish = interrupt;
  }
  orb.onpointerup = orb.onpointercancel = orb.onlostpointercapture = end;
  orb.onclick = (e) => {
    if (moved && e.detail) {
      moved = false;
      return;
    }
    toggle();
  };
  orb.onkeydown = (e) => {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown'].includes(e.key) || drag) return;
    e.preventDefault();
    interrupt();
    const {width, height} = bounds();
    const horizontal = e.key === 'ArrowRight' || e.key === 'ArrowLeft';
    const axis = horizontal ? 'x' : 'y', other = horizontal ? 'y' : 'x';
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 16 : -16;
    // Move along an edge or cross to the opposite edge with an inward arrow.
    anchor[axis] = Number.isInteger(anchor[other])
      ? clamp(anchor[axis] + step / Math.max(1,horizontal ? width : height), 1, 0)
      : Number(step > 0);
    place();
  };
  window.addEventListener('resize', () => {
    if (drag) end({});
    interrupt();
    place();
  });
  window.addEventListener('blur', (e) => {
    end(e);
    close();
  });
  return place;
}

export function mountHistory(request, invitation, copyText) {
  const container = document.createElement('div');
  const root = container.attachShadow({ mode: 'open' });
  root.innerHTML =
    '<link rel="stylesheet" href="/history.css"><div id="scene"><div id="float"></div>' +
    '<button type="button" id="orb" class="glass" aria-label="parcheh" title="parcheh" aria-expanded="false">' +
    '<img src="/invite-brand/mark.png" draggable="false" alt=""></button><div id="status" role="status"></div></div>';
  const orb = root.querySelector('#orb'),
    panel = root.querySelector('#float'),
    status = root.querySelector('#status');
  container.hidden = true;
  root.querySelector('link').onload = () => {
    container.hidden = false;
    place();
  };
  document.body.append(container);
  const expanded = new Set(),
    thumbnails = new Map();
  let mode = 'closed',
    data,
    target,
    generation = 0,
    timer,
    notice,
    scroll = 0;
  const place = movable(root, () => (mode === 'closed' ? act('menu') : close()), close);
  function feedback(text) {
    clearTimeout(notice);
    status.textContent = text;
    place();
    notice = setTimeout(() => {
      status.textContent = '';
    }, 2400);
  }
  function close() {
    generation++;
    clearTimeout(timer);
    observer.disconnect();
    mode = 'closed';
    data = undefined;
    scroll = 0;
    expanded.clear();
    thumbnails.clear();
    panel.replaceChildren();
    orb.setAttribute('aria-expanded', 'false');
    place();
  }
  const observer = new IntersectionObserver((items) => {
    for (const item of items) {
      if (!item.isIntersecting) continue;
      const el = item.target,
        rev = el.dataset.shot;
      observer.unobserve(el);
      if (!thumbnails.has(rev)) {
        if (thumbnails.size >= 20) thumbnails.delete(thumbnails.keys().next().value);
        thumbnails.set(
          rev,
          request('thumbnail?rev=' + rev).catch(() => ({})),
        );
      }
      thumbnails.get(rev).then(({ html }) => {
        if (html && el.isConnected) el.replaceChildren(thumbnail(html));
      });
    }
  });
  function paint(next, html, focus) {
    mode = next;
    observer.disconnect();
    panel.innerHTML = html;
    orb.setAttribute('aria-expanded', 'true');
    panel.querySelectorAll('[data-shot]').forEach((el) => observer.observe(el));
    place();
    const feed = panel.querySelector('.feed');
    if (feed) feed.scrollTop = scroll;
    const control = [...panel.querySelectorAll('button')].find((b) => b.dataset.action === focus);
    (control ?? panel.querySelector('.panel button'))?.focus({ preventScroll: true });
  }
  function poll(epoch) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      if (epoch !== generation || !['history', 'detail'].includes(mode)) return;
      try {
        const next = await request('versions');
        if (epoch !== generation) return;
        if (
          next.local !== data.local ||
          next.versions.length !== data.versions.length ||
          next.here !== data.here ||
          JSON.stringify(next.people) !== JSON.stringify(data.people)
        ) {
          scroll = panel.querySelector('.feed')?.scrollTop ?? scroll;
          if (mode === 'detail' && !next.versions.some(v => v.rev === target)) mode = 'history';
          data = next;
          paint(mode, historyMarkup(data, expanded, mode, target), root.activeElement?.dataset.action);
        }
      } catch {
        /* Keep the current view until the room reconnects. */
      }
      if (epoch === generation) poll(epoch);
    }, 1600);
  }
  async function act(action) {
    const epoch = ++generation;
    clearTimeout(timer);
    scroll = panel.querySelector('.feed')?.scrollTop ?? scroll;
    try {
      if (action === 'close') {
        close();
        orb.focus();
        return;
      }
      if (action === 'invite') {
        const link = invitation();
        if (!link) return close();
        const copied = await copyText(link);
        if (epoch !== generation) return;
        if (copied) {
          close();
          feedback('Invite copied');
          return;
        }
        const field = document.createElement('input');
        field.readOnly = true;
        field.value = link;
        field.setAttribute('aria-label', 'Invite link');
        panel.querySelector('.menu').prepend(field);
        field.select();
        return;
      }
      if (action === 'menu') {
        const { editor, away, local } = await request('menu');
        if (epoch !== generation) return;
        if (!editor) {
          close();
          container.hidden = true;
          return;
        }
        paint(
          'menu',
          '<div class="panel menu">' +
            (!local && invitation() ? button('invite', icon('invite', 20) + 'Invite') : '') +
            button('history', icon('history', 20) + 'Changes history') +
            (away ? button('confirm', icon('star', 20) + 'Make this Main', 'make') : '') +
            '</div>',
        );
        return;
      }
      if (['visit', 'main', 'promote'].includes(action)) {
        if (action === 'promote') await request('promote', { sourceRev: data.here, mainRev: data.main });
        else if (action === 'main' || target !== data.here)
          await request('visit', { rev: action === 'main' || target === data.main ? 0 : target });
        if (epoch === generation) {
          close();
          if (action === 'promote') feedback('Main updated');
        }
        return;
      }
      let next = 'history',
        focus;
      if (action.startsWith('pick-')) {
        target = Number(action.slice(5));
        next = 'detail';
      } else if (action.startsWith('fold-')) {
        const rev = Number(action.slice(5));
        if (expanded.has(rev)) expanded.delete(rev);
        else expanded.add(rev);
        focus = action;
      } else {
        const result = await request('versions');
        if (epoch !== generation) return;
        data = result;
        if (action === 'confirm') {
          if (data.here === data.main) return close();
          next = 'confirm';
        }
        if (mode === 'detail') focus = 'pick-' + target;
      }
      paint(next, historyMarkup(data, expanded, next, target), focus);
      if (next !== 'confirm') poll(epoch);
    } catch (error) {
      if (epoch !== generation) return;
      close();
      feedback(
        error.status === 409
          ? 'Versions changed. Reopen Changes history.'
          : 'Couldn’t reach this room. Try again.',
      );
    }
  }
  panel.addEventListener('click', (e) => {
    const control = e.target.closest('button[data-action]');
    if (control) void act(control.dataset.action);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && mode !== 'closed') {
      close();
      orb.focus();
    }
  });
  document.addEventListener(
    'pointerdown',
    (e) => {
      if (!e.composedPath().includes(container)) close();
    },
    true,
  );
  document.fonts.ready.then(place);
  return close;
}
