/* Trip Journal: works offline, keeps an outbox on the phone, and sends entries
   to the family's Google Sheet whenever Google can be reached.
   The trip content (names, itinerary, sheet address) is encrypted in data.enc.json
   and only opens with the family passcode. */
(function () {
'use strict';

var D = null;                 // decrypted trip data
var TOKEN = '';               // sync token sent to the sheet
var TEXT = ['threeWords','bestMoment','learned','food','ren','answer','grateful','chineseWord'];
var S = { name:'', day:1, mood:'', yum:0, spotted:false, syncing:false };

function $(id){ return document.getElementById(id); }
function esc(s){ return String(s == null ? '' : s).replace(/[&<>"']/g, function(c){ return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); }
function ls(k, v){
  try {
    if (v === undefined) return localStorage.getItem('tj_' + k);
    if (v === null) localStorage.removeItem('tj_' + k); else localStorage.setItem('tj_' + k, v);
  } catch (e) { return null; }
}
function lsj(k, v){ if (v === undefined) { try { return JSON.parse(ls(k) || 'null'); } catch (e) { return null; } } ls(k, v === null ? null : JSON.stringify(v)); }
function b64(buf){ var s = '', a = new Uint8Array(buf); for (var i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s); }
function unb64(s){ var b = atob(s), a = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
function hex(buf){ return Array.prototype.map.call(new Uint8Array(buf), function(x){ return ('0' + x.toString(16)).slice(-2); }).join(''); }
function nowIso(){ return new Date().toISOString(); }

/* ---------------- passcode ---------------- */
var code = '';
function buildPad(){
  var keys = ['1','2','3','4','5','6','7','8','9','','0','⌫'];
  keys.forEach(function(k){
    var b = document.createElement('button');
    b.type = 'button'; b.textContent = k;
    if (k === '') { b.style.visibility = 'hidden'; }
    if (k === '⌫') { b.className = 'ghost'; b.setAttribute('aria-label', 'Delete'); }
    b.onclick = function(){ press(k); };
    $('pad').appendChild(b);
  });
  document.addEventListener('keydown', function(e){
    if ($('lock').classList.contains('hidden')) return;
    if (/^[0-9]$/.test(e.key)) press(e.key);
    if (e.key === 'Backspace') press('⌫');
  });
}
function paintDots(){ Array.prototype.forEach.call($('dots').children, function(d, i){ d.classList.toggle('on', i < code.length); }); }
function press(k){
  if (S.unlocking) return;
  if (k === '⌫') code = code.slice(0, -1);
  else if (k && code.length < 6) code += k;
  paintDots();
  if (code.length === 6) unlock(code);
}

function getBundle(){
  return fetch('data.enc.json', { cache: 'no-cache' }).then(function(r){ if (!r.ok) throw new Error('load'); return r.json(); })
    .then(function(j){ lsj('bundle', j); return j; })
    .catch(function(){ var j = lsj('bundle'); if (j) return j; throw new Error('offline-first-run'); });
}
function decryptWith(key, bundle){
  return crypto.subtle.decrypt({ name:'AES-GCM', iv: unb64(bundle.iv) }, key, unb64(bundle.ct))
    .then(function(pt){ return JSON.parse(new TextDecoder().decode(pt)); });
}
function unlock(pw){
  S.unlocking = true;
  $('lockMsg').className = 'lockmsg'; $('lockMsg').textContent = 'Unlocking…';
  var bundle;
  getBundle().then(function(b){
    bundle = b;
    return crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveKey']);
  }).then(function(base){
    return crypto.subtle.deriveKey({ name:'PBKDF2', salt: unb64(bundle.salt), iterations: bundle.iter, hash:'SHA-256' },
      base, { name:'AES-GCM', length:256 }, true, ['decrypt']);
  }).then(function(key){
    return decryptWith(key, bundle).then(function(data){ return { key:key, data:data }; });
  }).then(function(r){
    return Promise.all([crypto.subtle.exportKey('raw', r.key), crypto.subtle.digest('SHA-256', new TextEncoder().encode('tj-sync:' + pw))])
      .then(function(x){ ls('key', b64(x[0])); ls('token', hex(x[1])); TOKEN = hex(x[1]); start(r.data); });
  }).catch(function(err){
    code = ''; paintDots();
    $('dots').classList.add('shake'); setTimeout(function(){ $('dots').classList.remove('shake'); }, 450);
    $('lockMsg').className = 'lockmsg err';
    $('lockMsg').textContent = err && err.message === 'offline-first-run'
      ? 'Please connect to the internet the first time you open the journal.'
      : 'That passcode did not work. Please try again.';
  }).then(function(){ S.unlocking = false; });
}
function tryRemembered(){
  var k = ls('key'), t = ls('token'), bundle = lsj('bundle');
  if (!k || !t) return Promise.resolve(false);
  return getBundle().catch(function(){ return bundle; }).then(function(b){
    if (!b) return false;
    return crypto.subtle.importKey('raw', unb64(k), 'AES-GCM', true, ['decrypt'])
      .then(function(key){ return decryptWith(key, b); })
      .then(function(data){ TOKEN = t; start(data); return true; })
      .catch(function(){ ls('key', null); ls('token', null); ls('changed', '1'); return false; });
  });
}
// The sheet refused this phone's passcode: it has been changed. Unsent entries stay in the outbox.
function passcodeChanged(){
  saveDraftNow();
  ls('key', null); ls('token', null); ls('changed', '1');
  location.reload();
}
window.lockApp = function(){
  saveDraftNow();
  ls('key', null); ls('token', null); ls('name', null);
  location.reload();
};

/* ---------------- start ---------------- */
function start(data){
  D = data;
  $('lock').classList.add('hidden');
  $('app').classList.remove('hidden');
  $('tripLine').textContent = D.title + ' · ' + D.subtitle;
  $('barSub').textContent = D.title;
  buildWho(); buildDays(); buildMoods(); buildStars();
  TEXT.forEach(function(f){ $(f).addEventListener('input', keepDraft); });
  showInstallHint();
  paintSync();
  var last = ls('name');
  if (last) pickName(last); else showWho();
  syncNow(false);
  window.addEventListener('online', function(){ syncNow(false); });
  document.addEventListener('visibilitychange', function(){ if (!document.hidden) syncNow(false); });
  setInterval(function(){ if (outboxCount()) syncNow(false); }, 60000);
}

function initials(n){ return String(n).trim().charAt(0).toUpperCase(); }
var AVC = ['#567542','#7a6222','#40461c','#8d722b','#5a5d3c','#6f8a52','#9a7b35'];
function avColour(n){ var h = 0; for (var i = 0; i < n.length; i++) h = (h * 31 + n.charCodeAt(i)) % 997; return AVC[h % AVC.length]; }

function buildWho(){
  var box = $('whoBtns'); box.innerHTML = '';
  var people = D.family.slice();
  var fam = people.map(function(p){ return p.zh.toLowerCase(); });
  (lsj('others') || []).forEach(function(n){ if (fam.indexOf(n.toLowerCase()) < 0) people.push({ zh:n, en:'' }); });
  people.forEach(function(p, i){
    var b = document.createElement('button'); b.className = 'chip'; b.type = 'button';
    var col = i < D.family.length ? AVC[i % AVC.length] : avColour(p.zh);
    b.innerHTML = '<span class="av" style="background:' + col + '">' + esc(initials(p.zh)) + '</span><span><b>' + esc(p.zh) + '</b><span>' + esc(p.en) + '</span></span>';
    b.onclick = function(){ pickName(p.zh); };
    box.appendChild(b);
  });
}
function showWho(){
  $('journal').classList.add('hidden'); $('saveBar').classList.add('hidden');
  $('whoScreen').classList.remove('hidden'); window.scrollTo(0, 0);
}
window.pickOther = function(){
  var n = $('otherName').value.trim(); if (!n) return;
  var o = lsj('others') || []; if (o.indexOf(n) < 0) { o.push(n); lsj('others', o); }
  $('otherName').value = ''; buildWho(); pickName(n);
};
window.changeName = function(){ saveDraftNow(); ls('name', null); showWho(); };

function pickName(n){
  S.name = n; ls('name', n);
  var i = D.family.map(function(p){ return p.zh; }).indexOf(n);
  $('meAv').textContent = initials(n);
  $('meAv').style.background = i >= 0 ? AVC[i % AVC.length] : avColour(n);
  $('meName').textContent = n;
  $('whoScreen').classList.add('hidden');
  $('journal').classList.remove('hidden'); $('saveBar').classList.remove('hidden');
  $('famBox').classList.add('hidden');
  S.day = defaultDay();
  render();
  pullMine();
  window.scrollTo(0, 0);
}
function todayIso(){ var d = new Date(), m = d.getMonth() + 1, x = d.getDate(); return d.getFullYear() + '-' + (m < 10 ? '0' : '') + m + '-' + (x < 10 ? '0' : '') + x; }
function defaultDay(){
  var t = todayIso(), T = D.trip;
  if (t <= T[0].date) return 1;
  if (t >= T[T.length - 1].date) return T.length;
  for (var i = 0; i < T.length; i++) if (T[i].date === t) return T[i].day;
  return 1;
}

/* ---------------- local store ---------------- */
function keyOf(name, day){ return String(name).trim().toLowerCase() + '|' + day; }
function entries(){ return lsj('entries') || {}; }
function outbox(){ return lsj('outbox') || {}; }
function outboxCount(){ return Object.keys(outbox()).length; }
function myEntry(day){ return entries()[keyOf(S.name, day)] || null; }

/* ---------------- building blocks ---------------- */
function buildDays(){
  var box = $('dayBtns'); box.innerHTML = '';
  D.trip.forEach(function(t){
    var b = document.createElement('button'); b.type = 'button'; b.id = 'day' + t.day;
    b.innerHTML = '<b>Day ' + t.day + '</b><span>' + esc(t.short) + '</span>';
    b.onclick = function(){ saveDraftNow(); S.day = t.day; $('famBox').classList.add('hidden'); render(); window.scrollTo({ top:0, behavior:'smooth' }); };
    box.appendChild(b);
  });
}
function buildMoods(){
  var box = $('moods'); box.innerHTML = '';
  D.moods.forEach(function(m){
    var b = document.createElement('button'); b.type = 'button'; b.dataset.v = m.v;
    b.innerHTML = '<em>' + m.e + '</em><span>' + esc(m.v) + '</span>';
    b.onclick = function(){ S.mood = (S.mood === m.v ? '' : m.v); paintMood(); keepDraft(); };
    box.appendChild(b);
  });
}
function paintMood(){ Array.prototype.forEach.call($('moods').children, function(b){ b.classList.toggle('on', b.dataset.v === S.mood); }); }
function buildStars(){
  var box = $('yum'); box.innerHTML = '';
  for (var i = 1; i <= 5; i++) (function(n){
    var b = document.createElement('button'); b.type = 'button'; b.textContent = '★'; b.setAttribute('aria-label', n + ' stars');
    b.onclick = function(){ S.yum = (S.yum === n ? 0 : n); paintStars(); keepDraft(); };
    box.appendChild(b);
  })(i);
  var s = document.createElement('small'); s.id = 'yumText'; box.appendChild(s);
}
function paintStars(){
  var bs = $('yum').querySelectorAll('button');
  for (var i = 0; i < bs.length; i++) bs[i].classList.toggle('on', i < S.yum);
  $('yumText').textContent = ['How yummy?','Not for me','It was okay','Quite nice','Yummy!','Super yummy!'][S.yum];
}

/* ---------------- render ---------------- */
function render(){
  var t = D.trip[S.day - 1], all = entries();
  D.trip.forEach(function(x){
    var b = $('day' + x.day);
    b.classList.toggle('on', x.day === S.day);
    b.classList.toggle('done', !!all[keyOf(S.name, x.day)]);
  });
  var on = $('day' + S.day); if (on.scrollIntoView) on.scrollIntoView({ inline:'center', block:'nearest' });

  $('dayHead').innerHTML =
    '<div class="kicker">Day ' + t.day + ' · ' + esc(t.label) + '</div>' +
    '<h2>' + esc(t.place) + '</h2>' +
    '<div style="color:var(--soft)">' + esc(t.title) + '</div>' +
    '<ul class="plan">' + t.plan.map(function(p){ return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' +
    '<label class="spot"><input type="checkbox" id="spotted"><div><b>Spot it! 找一找</b><br>' + esc(t.spot) + '</div></label>';
  $('spotted').onchange = function(){ S.spotted = this.checked; keepDraft(); };
  $('learnedHint').textContent = t.learnedHint;
  $('questionText').textContent = t.question;
  $('questionHint').textContent = t.qhint;

  var src = readDraft() || myEntry(S.day) || {};
  TEXT.forEach(function(f){ $(f).value = src[f] || ''; });
  S.mood = src.mood || ''; S.yum = Number(src.yum) || 0;
  S.spotted = src.spotted === 'Yes'; $('spotted').checked = S.spotted;
  paintMood(); paintStars(); paintProgress(); paintStatus();
}
function paintProgress(){
  var all = entries(), n = 0;
  D.trip.forEach(function(t){ if (all[keyOf(S.name, t.day)]) n++; });
  $('progBar').style.width = (n / D.trip.length * 100) + '%';
  $('progText').textContent = n === 0 ? 'Your journey starts here. ' + D.trip.length + ' days to fill!'
    : n === D.trip.length ? 'All ' + n + ' days written. What a journey!' : n + ' of ' + D.trip.length + ' days written';
}
function paintStatus(){
  var k = keyOf(S.name, S.day), e = myEntry(S.day);
  if (readDraft()) setStatus('You have changes not saved yet.');
  else if (outbox()[k]) setStatus('Saved on this phone. Will upload when online.');
  else if (e) setStatus('Saved and uploaded ✓');
  else setStatus('');
}

/* ---------------- drafts ---------------- */
function draftKey(){ return 'draft_' + keyOf(S.name, S.day); }
function collect(){
  var t = D.trip[S.day - 1];
  var e = { name:S.name, day:S.day, date:t.label, place:t.place, mood:S.mood, yum:S.yum || '',
            spotted:S.spotted ? 'Yes' : '', question:t.question };
  TEXT.forEach(function(f){ e[f] = $(f).value.trim(); });
  return e;
}
function isEmpty(e){ return !e.mood && !e.yum && !e.spotted && TEXT.every(function(f){ return !e[f]; }); }
function same(a, b){
  return TEXT.concat(['mood','yum','spotted']).every(function(f){ return String(a[f] || '') === String(b[f] || ''); });
}
var dt;
function keepDraft(){ clearTimeout(dt); dt = setTimeout(saveDraftNow, 400); }
function saveDraftNow(){
  if (!S.name || !D || $('journal').classList.contains('hidden')) return;
  var e = collect(), saved = myEntry(S.day);
  if ((isEmpty(e) && !saved) || (saved && same(e, saved))) { ls(draftKey(), null); paintStatus(); return; }
  lsj(draftKey(), e); setStatus('You have changes not saved yet.');
}
function readDraft(){ return lsj(draftKey()); }

/* ---------------- save ---------------- */
window.save = function(){
  var e = collect();
  if (isEmpty(e)) { setStatus('Write at least one thing first 🙂', true); return; }
  e.clientUpdated = nowIso();
  var k = keyOf(e.name, e.day);
  var all = entries(); all[k] = e; lsj('entries', all);
  var ob = outbox(); ob[k] = e; lsj('outbox', ob);
  ls(draftKey(), null);
  toast('Saved ✓ 已保存');
  render(); paintSync();
  syncNow(false);
};

/* ---------------- sync with the sheet ---------------- */
function post(body, ms){
  var ctl = window.AbortController ? new AbortController() : null;
  var timer = setTimeout(function(){ if (ctl) ctl.abort(); }, ms || 20000);
  body.token = TOKEN;
  return fetch(D.endpoint, { method:'POST', body: JSON.stringify(body), redirect:'follow', signal: ctl ? ctl.signal : undefined })
    .then(function(r){ return r.json(); })
    .then(function(j){
      clearTimeout(timer);
      if (!j.ok && j.error === 'not allowed') { passcodeChanged(); throw new Error('locked'); }
      if (!j.ok) throw new Error(j.error || 'failed');
      return j;
    },
          function(err){ clearTimeout(timer); throw err; });
}
window.syncNow = function(manual){
  if (S.syncing || !D) return;
  var ob = outbox(), list = Object.keys(ob).map(function(k){ return ob[k]; });
  if (!list.length) { if (manual) toast('Everything is uploaded ✓'); paintSync(); return; }
  S.syncing = true; paintSync();
  post({ action:'save', entries:list }).then(function(j){
    var cur = outbox(), all = entries();
    (j.saved || []).forEach(function(s){
      var k = keyOf(s.name, s.day);
      if (cur[k] && cur[k].clientUpdated === s.clientUpdated) delete cur[k];
      if (all[k] && all[k].clientUpdated === s.clientUpdated) all[k].updatedAt = s.updatedAt;
    });
    lsj('outbox', cur); lsj('entries', all);
    if (manual) toast('Uploaded ✓');
  }).catch(function(){
    if (manual) toast('No connection yet. Will try again.');
  }).then(function(){
    S.syncing = false; paintSync();
    if (S.name && !$('journal').classList.contains('hidden')) paintStatus();
  });
};
function paintSync(){
  var n = outboxCount(), c = $('syncChip');
  c.classList.toggle('wait', n > 0);
  $('syncText').textContent = S.syncing ? 'Uploading…' : n ? n + ' to upload' : 'All uploaded';
}
// Bring in this person's entries written on another phone.
function pullMine(){
  var name = S.name;
  post({ action:'mine', name:name }, 15000).then(function(j){
    if (S.name !== name) return;
    var all = entries(), ob = outbox(), changed = false;
    (j.entries || []).forEach(function(e){
      var k = keyOf(e.name, e.day), mine = all[k];
      if (ob[k]) return;
      if (!mine || String(e.clientUpdated || '') > String(mine.clientUpdated || '')) { all[k] = e; changed = true; }
    });
    if (changed) { lsj('entries', all); if (!readDraft()) render(); else paintProgress(); }
  }).catch(function(){});
}

/* ---------------- family view ---------------- */
window.showFamily = function(){
  var box = $('famBox'), day = S.day;
  box.classList.remove('hidden');
  var cached = lsj('fam_' + day);
  box.innerHTML = '<div class="hint">Loading…</div>';
  post({ action:'family', day:day }, 15000).then(function(j){
    lsj('fam_' + day, { at: nowIso(), list: j.entries || [] });
    drawFamily(j.entries || [], '');
  }).catch(function(){
    if (cached) drawFamily(cached.list, 'No connection now. This is what was there when last online.');
    else box.innerHTML = '<div class="hint">You need a connection to see the family\'s entries. Your own writing is safe on this phone.</div>';
  });
};
function drawFamily(list, note){
  var mood = {}; D.moods.forEach(function(m){ mood[m.v] = m.e; });
  var others = list.filter(function(e){ return String(e.name).trim().toLowerCase() !== S.name.toLowerCase(); });
  var html = note ? '<div class="hint">' + esc(note) + '</div>' : '';
  if (!others.length) html += '<div class="hint">No one else has written for this day yet. Ask them at dinner!</div>';
  html += others.map(function(e){
    return '<div class="e"><div class="n">' + esc(e.name) + ' ' + (mood[e.mood] || '') + '</div>' +
      (e.threeWords ? '<p><b>Day in 3 words</b>' + esc(e.threeWords) + '</p>' : '') +
      (e.bestMoment ? '<p><b>Best moment</b>' + esc(e.bestMoment) + '</p>' : '') +
      (e.ren ? '<p><b>仁 moment</b>' + esc(e.ren) + '</p>' : '') +
      (e.answer ? '<p><b>Thinking question</b>' + esc(e.answer) + '</p>' : '') + '</div>';
  }).join('');
  $('famBox').innerHTML = html;
}

/* ---------------- helpers ---------------- */
function setStatus(m, err){ var s = $('status'); s.textContent = m; s.classList.toggle('err', !!err); }
var tt;
function toast(m){
  var t = $('toast'); t.textContent = m; t.classList.remove('hidden'); t.style.opacity = 1;
  clearTimeout(tt); tt = setTimeout(function(){ t.style.opacity = 0; setTimeout(function(){ t.classList.add('hidden'); }, 300); }, 1900);
}
function showInstallHint(){
  var standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone;
  $('installHint').textContent = standalone ? '' :
    'Tip: add this journal to your home screen (Share, then "Add to Home Screen") so it opens without the internet.';
}

/* ---------------- boot ---------------- */
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function(){ navigator.serviceWorker.register('sw.js').catch(function(){}); });
}
buildPad();
tryRemembered().then(function(ok){
  if (ok) return;
  $('lock').classList.remove('hidden');
  if (ls('changed')) { $('lockMsg').textContent = 'The family passcode has changed. Please enter the new one.'; ls('changed', null); }
});
})();
