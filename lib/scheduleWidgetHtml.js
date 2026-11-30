export const SCHEDULE_WIDGET_HTML = `
<style>
main{display:flex;flex-direction:column;gap:8px;font-size:15px;line-height:1.25}
nav{display:flex;gap:3px;padding:3px;border-radius:10px;background:var(--tg-theme-secondary-bg-color)}
nav button{flex:1;min-height:32px;padding:3px 4px;border:0;border-radius:8px;background:transparent;color:var(--tg-theme-text-color);font:inherit;font-size:13px}
nav button.on{background:var(--tg-theme-button-color);color:var(--tg-theme-button-text-color)}
.head{display:flex;align-items:center;gap:6px}
.head>div{flex:1;min-width:0}
.head button{min-height:28px;padding:2px 8px;border:0;border-radius:8px;font:inherit;font-size:12px}
.title{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.sub{color:var(--tg-theme-hint-color);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.live{color:var(--tg-theme-accent-text-color);font-size:13px;font-weight:500}
.list{display:flex;flex-direction:column;gap:6px}
.row{display:flex;gap:8px;padding:7px 9px;border-radius:10px;background:var(--tg-theme-secondary-bg-color);border-left:3px solid transparent}
.row.on{border-left-color:var(--tg-theme-accent-text-color)}
.time{flex:0 0 42px;font-size:13px;font-variant-numeric:tabular-nums}
.time span{display:block;color:var(--tg-theme-hint-color);font-size:11px}
.body{flex:1;min-width:0}
.subj{font-weight:500;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.meta{color:var(--tg-theme-hint-color);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.days{display:grid;grid-template-columns:repeat(4,1fr);gap:6px}
.days button{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:54px;padding:4px 2px;border:0;border-radius:10px;background:var(--tg-theme-secondary-bg-color);color:var(--tg-theme-text-color);font:inherit}
.days button b{font-size:13px}
.days button small{color:var(--tg-theme-hint-color);font-size:11px}
.days button em{font-style:normal;font-size:11px;color:var(--tg-theme-accent-text-color)}
.days button.none{opacity:.45}
.pager{display:flex;align-items:center;justify-content:center;gap:10px}
.pager button{min-height:30px;padding:2px 12px;font-size:13px}
.pager span{font-size:12px;color:var(--tg-theme-hint-color)}
.empty{color:var(--tg-theme-hint-color);padding:4px 2px}
[hidden]{display:none!important}
</style>
<main>
<nav><button id="t">Сегодня</button><button id="n">Завтра</button><button id="w">Неделя</button></nav>
<div class="head">
<button id="back" hidden>← Неделя</button>
<div><div class="title" id="title"></div><div class="sub" id="sub"></div></div>
</div>
<div class="live" id="live"></div>
<div class="list" id="list"></div>
<div class="days" id="days" hidden></div>
<div class="empty" id="empty" hidden></div>
<div class="pager" id="pager" hidden><button id="prev">←</button><span id="page"></span><button id="next">→</button></div>
</main>
<script>
var W = window.TelegramWidget;
function $(id) { return document.getElementById(id); }
var S = null;
var busy = false;
function parse(text) { try { return JSON.parse(text); } catch (e) { return null; } }
function mins(t) { return t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : -1; }
function clock() { return (S.n + Math.floor((Date.now() - S.s) / 60000) + 1440) % 1440; }
function plural(n, one, few, many) {
  var a = Math.abs(n) % 100, b = a % 10;
  if (a > 10 && a < 20) return many;
  if (b > 1 && b < 5) return few;
  return b === 1 ? one : many;
}
function status() {
  if (!S || !S.y || S.r === 'w' || !S.l || !S.l.length) return '';
  var now = clock(), i, from, to;
  for (i = 0; i < S.l.length; i++) {
    from = mins(S.l[i][0]); to = mins(S.l[i][1]) || from + 90;
    if (now >= from && now < to) {
      return 'Сейчас идёт · до ' + S.l[i][1] + ' · ' + (to - now) + ' мин';
    }
  }
  for (i = 0; i < S.l.length; i++) {
    from = mins(S.l[i][0]);
    if (from > now) return 'До пары ' + (from - now) + ' мин · ' + S.l[i][0];
  }
  return 'На сегодня всё';
}
function node(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function clear(e) { e.textContent = ''; }
function render() {
  if (!S || S.err) {
    clear($('list')); clear($('days'));
    $('days').hidden = true; $('pager').hidden = true;
    $('live').textContent = '';
    $('empty').hidden = false;
    $('empty').textContent = (S && S.err) || 'Открой виджет заново.';
    $('title').textContent = 'Расписание';
    $('sub').textContent = '';
    return;
  }
  var week = S.r === 'w';
  $('t').className = S.r === 't' ? 'on' : '';
  $('n').className = S.r === 'n' ? 'on' : '';
  $('w').className = week || S.r.charAt(0) === 'd' ? 'on' : '';
  $('back').hidden = S.r.charAt(0) !== 'd';
  $('title').textContent = S.t || 'Расписание';
  $('sub').textContent = S.g || '';
  $('empty').hidden = true;
  $('pager').hidden = true;
  clear($('list'));
  clear($('days'));
  $('days').hidden = !week;
  if (week) { renderWeek(); return; }
  $('live').textContent = status();
  if (!S.l || !S.l.length) {
    $('empty').hidden = false;
    $('empty').textContent = S.e || 'Пар нет.';
    return;
  }
  var now = S.y ? clock() : -1;
  for (var i = 0; i < S.l.length; i++) {
    var r = S.l[i], from = mins(r[0]), to = mins(r[1]) || from + 90;
    var row = node('div', 'row' + (now >= from && now < to ? ' on' : ''));
    var time = node('div', 'time', r[0]);
    if (r[1]) time.appendChild(node('span', null, r[1]));
    var body = node('div', 'body');
    body.appendChild(node('div', 'subj', r[2]));
    var meta = [r[4], r[3], r[5]].filter(Boolean).join(' · ');
    if (meta) body.appendChild(node('div', 'meta', meta));
    row.appendChild(time);
    row.appendChild(body);
    $('list').appendChild(row);
  }
  if (S.pg > 1) {
    $('pager').hidden = false;
    $('page').textContent = (S.p + 1) + ' / ' + S.pg;
    $('prev').hidden = S.p === 0;
    $('next').hidden = S.p + 1 >= S.pg;
  }
}
function renderWeek() {
  var total = 0;
  for (var i = 0; i < S.d.length; i++) {
    var parts = S.d[i][0].split(' '), count = S.d[i][1];
    total += count;
    var b = node('button', count ? '' : 'none');
    b.appendChild(node('b', null, parts[0]));
    b.appendChild(node('small', null, parts[1] || ''));
    b.appendChild(node('em', null, count ? count + ' ' + plural(count, 'пара', 'пары', 'пар') : '—'));
    (function (index, pairs) {
      b.addEventListener('click', function () {
        if (pairs) open('d' + index);
      });
    })(i, count);
    $('days').appendChild(b);
  }
  $('live').textContent = total
    ? 'На неделе ' + total + ' ' + plural(total, 'пара', 'пары', 'пар')
    : 'На неделе пар нет';
}
function open(route) {
  if (busy) return;
  busy = true;
  $('live').textContent = 'Загрузка…';
  W.request('schedule:' + route).then(function (answer) {
    var next = parse(answer && answer.result);
    if (!next || next.err) {
      $('live').textContent = (next && next.err) || 'Не удалось обновить';
      return;
    }
    S = next;
    render();
  }, function () {
    $('live').textContent = 'Бот не ответил. Попробуй ещё раз.';
  }).finally(function () { busy = false; });
}
$('t').addEventListener('click', function () { open('t'); });
$('n').addEventListener('click', function () { open('n'); });
$('w').addEventListener('click', function () { open('w'); });
$('back').addEventListener('click', function () { open('w'); });
$('prev').addEventListener('click', function () { if (S.p > 0) open(S.r + ':' + (S.p - 1)); });
$('next').addEventListener('click', function () { if (S.p + 1 < S.pg) open(S.r + ':' + (S.p + 1)); });
S = parse(W && W.chatData);
render();
if (W && W.ready) W.ready();
setInterval(function () {
  if (S && S.y && S.r !== 'w') $('live').textContent = status();
}, 20000);
</script>`;
