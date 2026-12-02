(function () {
  'use strict';

  var API_URL = ''; 

  fetch(API_URL + '/api/health').catch(function(){});

  var pcInit = document.getElementById('playerContainer'); if (pcInit) pcInit.hidden = true;
  var plInit = document.getElementById('player'); if (plInit) plInit.hidden = true;

  var TG = window.Telegram && window.Telegram.WebApp;
  if (TG) {
    try { TG.ready(); TG.expand(); TG.setHeaderColor && TG.setHeaderColor('#0e1a27'); } catch (e) {}
    var tgHeader = document.getElementById('tgHeader');
    if (tgHeader) tgHeader.style.display = 'none';
    document.body.classList.add('telegram-mode');
  }

  var THEME_KEY = 'evu_theme';
  var ALBUM_KEY = 'evu_albums_v1';
  var LANG_KEY = 'evu_language';

  var THEME_NAMES = { blue: 'Midnight Blue', white: 'Snow White', black: 'AMOLED', purple: 'Purple Neon', emerald: 'Emerald', sunset: 'Sunset' };
  
  var library = [];
  var favs = [];
  var playlists = [];
  
  var albums = load(ALBUM_KEY, []);
  var language = load(LANG_KEY, 'ru');
  var activeAlbumIdx = null;
  var COVER_COLORS = ['#e85d75','#6c8ee0','#5bb98c','#d4a04c','#9b6dd6','#e07850','#4cb5d4','#d45c9e','#7bc65a','#c05a5a','#5a7bd4','#b8a04c','#8c6ce0','#4cc0a8','#d47898'];

  function load(key, fallback) {
    try { var v = JSON.parse(localStorage.getItem(key)); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  }
  function save(key, val) { localStorage.setItem(key, JSON.stringify(val)); }


  // ===== EVU CLUB: daily progress, rewards and referral growth =====
  var communityState = null;
  var communityBusy = false;

  function communityRequest(path, options) {
    options = options || {};
    options.headers = Object.assign({}, options.headers || {}, getAuthHeader());
    return fetch(API_URL + path, options);
  }

  async function loadCommunity() {
    if (!TG || !TG.initData || communityBusy) return;
    communityBusy = true;
    var loading = $('#clubLoading');
    if (loading && !communityState) loading.hidden = false;
    try {
      var response = await communityRequest('/api/community');
      if (!response.ok) throw new Error('community unavailable');
      communityState = await response.json();
      renderCommunity(communityState);
    } catch (error) {
      console.warn('[EvuMusic] community load failed:', error);
      if (loading) loading.textContent = 'Не удалось загрузить клуб. Попробуй открыть раздел ещё раз.';
    } finally {
      communityBusy = false;
    }
  }

  async function recordCommunityAction(action, extra) {
    if (!TG || !TG.initData) return;
    var payload = Object.assign({ action: action }, extra || {});
    try {
      var response = await communityRequest('/api/community/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!response.ok) return;
      if ($('#page-club') && $('#page-club').classList.contains('active')) {
        communityState = await response.json();
        renderCommunity(communityState);
      }
    } catch (error) {
      console.warn('[EvuMusic] community action failed:', error);
    }
  }

  function renderCommunity(data) {
    if (!data) return;
    var loading = $('#clubLoading'); if (loading) loading.hidden = true;
    var content = $('#clubContent'); if (content) content.hidden = false;
    var level = Number(data.level || 1);
    var xp = Number(data.xp || 0);
    var progress = Math.max(0, Math.min(100, Number(data.xp_progress || 0)));
    var setText = function (selector, value) { var el = $(selector); if (el) el.textContent = value; };
    setText('#clubLevelName', (data.level_title || 'Искатель') + ' · уровень ' + level);
    setText('#clubLevelNumber', String(level).padStart(2, '0'));
    setText('#clubXpText', progress + ' / 100 XP до следующего уровня');
    setText('#clubTotalXp', xp.toLocaleString('ru-RU') + ' XP накоплено');
    var progressEl = $('#clubXpProgress'); if (progressEl) progressEl.style.width = progress + '%';
    setText('#clubStreak', Number(data.streak || 0));
    setText('#clubTodayXp', '+' + Number(data.today_xp || 0));
    setText('#clubInviteCount', Number(data.invited_count || 0));
    setText('#clubDailyPrompt', data.daily_prompt || 'Выбери свой настрой и задай тон этому дню.');
    setText('#clubInviteLink', data.invite_link || 'Ссылка недоступна');

    var moods = $$('#clubMoods [data-mood]');
    moods.forEach(function (button) {
      var selected = button.getAttribute('data-mood') === data.today_mood;
      button.classList.toggle('selected', selected);
      button.disabled = !!data.mood_completed;
    });
    setText('#clubMoodStatus', data.mood_completed ? 'Настрой дня сохранён. Увидимся завтра ✨' : 'Один тап — и ежедневный импульс твой.');

    var missions = $('#clubMissions');
    var missionCount = 0;
    if (missions) {
      var list = data.missions || [];
      missionCount = list.filter(function (mission) { return mission.done; }).length;
      missions.innerHTML = list.map(function (mission) {
        return '<article class="club-mission ' + (mission.done ? 'is-done' : '') + '">' +
          '<span class="club-mission__icon">' + esc(mission.icon || '✦') + '</span>' +
          '<div class="club-mission__body"><div class="club-mission__title">' + esc(mission.title) + '</div>' +
          '<div class="club-mission__desc">' + esc(mission.description) + '</div>' +
          '<div class="club-mission__foot"><span>' + (mission.done ? 'Выполнено ✓' : 'Ждёт тебя') + '</span><span class="club-mission__reward">+' + Number(mission.reward || 0) + ' XP</span></div></div></article>';
      }).join('');
    }
    setText('#clubMissionCount', missionCount + ' / ' + ((data.missions || []).length || 0));

    var badges = $('#clubBadges');
    if (badges) {
      badges.innerHTML = (data.badges || []).map(function (badge) {
        return '<div class="club-badge ' + (badge.unlocked ? 'unlocked' : '') + '"><span class="club-badge__icon">' + esc(badge.icon) + '</span><b>' + esc(badge.title) + '</b><span>' + esc(badge.description) + '</span></div>';
      }).join('');
    }

    var leaderboard = $('#clubLeaderboard');
    if (leaderboard) {
      var rows = data.leaderboard || [];
      leaderboard.innerHTML = rows.length ? rows.map(function (person) {
        return '<div class="club-leader ' + (person.is_me ? 'is-me' : '') + '"><span class="club-leader__rank">' + Number(person.rank || 0) + '</span><span class="club-leader__name">' + esc(person.name || 'Участник') + (person.is_me ? ' · ты' : '') + '</span><span class="club-leader__level">ур. ' + Number(person.level || 1) + '</span><span class="club-leader__xp">' + Number(person.xp || 0) + ' XP</span></div>';
      }).join('') : '<div class="club-loading">Пока нет рейтинга. Будь первым!</div>';
    }
  }

  async function copyCommunityInvite() {
    var link = communityState && communityState.invite_link;
    if (!link) { toast('Ссылка пока не готова'); return; }
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(link);
      else {
        var field = document.createElement('textarea'); field.value = link; field.style.position = 'fixed'; field.style.opacity = '0'; document.body.appendChild(field); field.select(); document.execCommand('copy'); field.remove();
      }
      toast('Ссылка скопирована');
    } catch (error) { toast('Не удалось скопировать ссылку'); }
  }

  function shareCommunityInvite() {
    var link = communityState && communityState.invite_link;
    if (!link) { toast('Ссылка пока не готова'); return; }
    var shareUrl = 'https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent('Залетай в EvuMusic — там музыка, ежедневные миссии и свой клуб ✨');
    if (TG && typeof TG.openTelegramLink === 'function') TG.openTelegramLink(shareUrl);
    else window.open(shareUrl, '_blank', 'noopener');
  }

  var theme = load(THEME_KEY, 'blue');
  if (!THEME_NAMES[theme]) theme = 'blue';
  if (!Array.isArray(albums)) albums = [];

  var mymusicTab = 'fav';
  var searchTab = 'tracks';

  var trackRegistry = {};
  var searchTimer = null;
  var searchRequestId = 0;
  var searchController = null;
  var revalidateController = null;

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return Array.prototype.slice.call(document.querySelectorAll(s)); };

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function coverColor(n) { return COVER_COLORS[(n || 0) % COVER_COLORS.length]; }
  function coverLetter(t) { return (t || '?').charAt(0).toUpperCase(); }
  function toast(msg) { var el = $('#toast'); if(!el) return; el.textContent = msg; el.hidden = false; clearTimeout(el._t); el._t = setTimeout(function () { el.hidden = true; }, 2200); }

  function parseDuration(durStr) {
    if (!durStr) return 0;
    var parts = durStr.split(':');
    if (parts.length === 2) return parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
    return parseInt(durStr, 10) || 0;
  }

  // Один источник правды для полоски прогресса: работает с обычным аудио,
  // native HLS и HLS.js. В metadata duration иногда временно равен NaN/Infinity.
  var seekDrag = false;
  function playerDuration(audio, track) {
    var actual = Number(audio && audio.duration);
    if (Number.isFinite(actual) && actual > 0) return actual;
    var fromTrack = parseDuration(track && (track.dur || track.duration));
    return Number.isFinite(fromTrack) && fromTrack > 0 ? fromTrack : 0;
  }
  function updatePlayerProgress(audio, track, force) {
    if (!audio || previewAudio !== audio || (seekDrag && !force)) return;
    var bar = $('#playerProgress');
    if (!bar) return;
    var duration = playerDuration(audio, track);
    var current = Number(audio.currentTime) || 0;
    var percent = duration > 0 ? Math.max(0, Math.min(100, current / duration * 100)) : 0;
    bar.style.width = percent + '%';
    bar.style.setProperty('--player-progress', percent + '%');
    bar.setAttribute('aria-valuenow', String(Math.round(percent)));
  }
  function bindPlayerProgress(audio, track) {
    ['timeupdate', 'durationchange', 'loadedmetadata', 'loadeddata', 'playing', 'seeked', 'progress'].forEach(function (name) {
      audio.addEventListener(name, function () { updatePlayerProgress(audio, track); });
    });
    audio.addEventListener('ended', function () {
      if (previewAudio !== audio) return;
      var bar = $('#playerProgress');
      if (bar) { bar.style.width = '0%'; bar.style.setProperty('--player-progress', '0%'); }
    });
  }

  // ===== Кастомное окно подтверждения =====
  var confirmCb = null;
  function showConfirm(text, cb) { 
      var t = $('#confirmText'); if(t) t.textContent = text; 
      var o = $('#confirmOverlay'); if(o) o.hidden = false; 
      confirmCb = cb; 
  }
  var cCancel = $('#confirmCancel'); 
  if (cCancel) cCancel.addEventListener('click', function () { var o = $('#confirmOverlay'); if(o) o.hidden = true; confirmCb = null; });
  var cOk = $('#confirmOk'); 
  if (cOk) cOk.addEventListener('click', function () { 
      var o = $('#confirmOverlay'); if(o) o.hidden = true; 
      if (confirmCb) confirmCb(); 
      confirmCb = null; 
  });

  // ===== API Запросы =====
  function getAuthHeader() { return (TG && TG.initData) ? { 'Authorization': TG.initData } : {}; }

  async function loadUserData() {
    if (!TG || !TG.initData) return;
    try {
      var res = await fetch(API_URL + '/api/user_data', { headers: getAuthHeader() });
      if (!res.ok) throw new Error('Auth failed');
      var data = await res.json();
      favs = data.favorites || []; library = data.library || []; playlists = data.playlists || [];
      favs.forEach(registerTrack); library.forEach(registerTrack); playlists.forEach(function(p) { if(p.tracks) p.tracks.forEach(registerTrack); });
      refreshAll(); renderPlaylists(); 
    } catch (e) { console.error(e); }
  }

  async function apiToggleFav(tr, btn) {
    try {
      var res = await fetch(API_URL + '/api/favorites', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, getAuthHeader()),
        body: JSON.stringify({ id: String(tr.id), title: tr.title, artist: tr.artist, duration: tr.dur || '', cover: tr.cover || '', source: tr.source || '', preview: tr.preview || '' })
      });
      if (!res.ok) throw new Error();
      var data = await res.json();
      var isAdded = data.status === 'added';

      if (isAdded) { favs.push(tr); toast('Добавлено в любимое'); recordCommunityAction('favorite'); }
      else { favs = favs.filter(function(f) { return String(f.id) !== String(tr.id); }); toast('Убрано из любимого'); }

      if (btn) {
        btn.classList.toggle('active', isAdded);
        btn.innerHTML = isAdded ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 20.5s-7.5-4.7-7.5-10A4.2 4.2 0 0 1 12 7.5a4.2 4.2 0 0 1 7.5 3c0 5.3-7.5 10-7.5 10z"/></svg>' : '<svg viewBox="0 0 24 24" fill="none"><path d="M12 20.5s-7.5-4.7-7.5-10A4.2 4.2 0 0 1 12 7.5a4.2 4.2 0 0 1 7.5 3c0 5.3-7.5 10-7.5 10z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>';
      }
      refreshAll(); 
    } catch (e) { toast('Ошибка'); }
  }

  // Отправка трека как загруженного аудиофайла через альтернативный источник.
  async function apiSendToChat(tr, btn) {
    try {
      toast('Ищу аудиоверсию и отправляю в чат…');
      var response = await fetch(API_URL + '/api/send_to_chat', {
        method: 'POST',
        headers: Object.assign({ 'Content-Type': 'application/json' }, getAuthHeader()),
        body: JSON.stringify({ id: String(tr.id), title: tr.title, artist: tr.artist, duration: tr.dur || '', cover: tr.cover || '', source: tr.source || '', preview: tr.preview || '' })
      });
      var data = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(data.detail || data.error || 'send failed');
      toast('Ищу версию не из SoundCloud. Результат придёт в чат с ботом');
    } catch (e) {
      console.error('[EvuMusic] send to chat failed:', e);
      toast('Не удалось отправить трек. Попробуй позже');
    }
  }

  async function apiDeletePlaylist(playlistId) {
    try {
      var res = await fetch(API_URL + '/api/playlists/' + playlistId, { method: 'DELETE', headers: getAuthHeader() });
      return res.ok;
    } catch (e) { return false; }
  }

  async function apiCreatePlaylist(name) {
    try {
      var res = await fetch(API_URL + '/api/playlists', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, getAuthHeader()),
        body: JSON.stringify({ title: name })
      });
      if (!res.ok) throw new Error();
      return await res.json();
    } catch (e) { toast('Ошибка'); return null; }
  }

  async function apiAddTrackToPlaylist(playlistId, tr) {
    try {
      var res = await fetch(API_URL + '/api/playlists/add_track', {
        method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, getAuthHeader()),
        body: JSON.stringify({ playlist_id: playlistId, id: String(tr.id), title: tr.title, artist: tr.artist, duration: tr.dur || '', cover: tr.cover || '', source: tr.source || '', preview: tr.preview || '' })
      });
      return res.ok;
    } catch (e) { return false; }
  }

  // ===== Тема =====
  function applyTheme(name) {
    theme = name; document.documentElement.setAttribute('data-theme', name);
    var meta = document.querySelector('meta[name=theme-color]'); var themeColors = { blue:'#0b1622', white:'#ffffff', black:'#000000', purple:'#100d1d', emerald:'#071a18', sunset:'#1d1117' }; if(meta) meta.setAttribute('content', themeColors[name] || themeColors.blue);
    var tv = $('#themeValue'); if (tv) tv.textContent = THEME_NAMES[name] || name;
    $$('.theme-option').forEach(function (b) { b.classList.toggle('selected', b.getAttribute('data-theme-pick') === name); });
    save(THEME_KEY, name);
  }
  applyTheme(theme);

  // ===== Навигация =====
  (function installSupportBannerOnPages() {
    var original = document.querySelector('#page-mymusic .support-banner'); if (!original) return;
    document.querySelectorAll('.page:not(#page-settings)').forEach(function(page) { if (!page.querySelector('.support-banner')) page.insertBefore(original.cloneNode(true), page.firstChild); });
  })();

  function goPage(name) {
    $$('.page').forEach(function (p) { p.classList.remove('active'); });
    var page = $('#page-' + name); if (page) page.classList.add('active');
    $$('.nav__item[data-page]').forEach(function (b) { b.classList.toggle('active', b.getAttribute('data-page') === name); });
    var content = $('.content'); if(content) content.scrollTop = 0;
    
    setTimeout(setupAnimations, 50);
    if (name === 'mymusic') {
      restoreMissingPreviews();
    }
    if (name === 'club') loadCommunity();
  }
  $$('.nav__item[data-page]').forEach(function (btn) { btn.addEventListener('click', function () { goPage(btn.getAttribute('data-page')); }); });
  $$('[data-goto]').forEach(function (btn) { btn.addEventListener('click', function () { goPage(btn.getAttribute('data-goto')); }); });

  // ===== Tabs =====
  function bindTabs(selector, attr, onChange) {
    $$(selector).forEach(function (tab) { tab.addEventListener('click', function () { $$(selector).forEach(function (t) { t.classList.remove('active'); }); tab.classList.add('active'); onChange(tab.getAttribute(attr)); }); });
  }
  bindTabs('[data-mymusic-tab]', 'data-mymusic-tab', function (v) { mymusicTab = v; renderMyMusic(); });
  bindTabs('[data-search-tab]', 'data-search-tab', function (v) { searchTab = v; renderSearch(); });

  function registerTrack(t) { if (!t || t.id == null) return t; trackRegistry[String(t.id)] = t; return t; }

  // ===== Поиск =====
  function absUrl(u) { if (!u) return ''; if (u.indexOf('http') === 0) return u; return API_URL + u; }

  // Кеши: повторный поиск отрисовывается мгновенно, данные обновляются в фоне
  var searchCache = {};     // query -> tracks[]
  var albumCache = {};      // query -> albums[]
  var albumTracksCache = {}; // albumId -> data

  function mapTracks(d) {
    return (d.tracks || []).map(function (t) {
      var dur = t.dur || (t.duration ? Math.floor(t.duration / 60) + ':' + ('0' + (t.duration % 60)).slice(-2) : '');
      return { id: String(t.id), title: t.title, artist: t.artist || '', dur: dur, cover: absUrl(t.cover || ''), preview: absUrl(t.preview_url || t.preview || t.stream_url || ''), full: t.full !== false, source: t.source || 'ru' };
    }).filter(function (t) { return !!t.preview && t.full !== false; });
  }

  function fetchTracks(query, signal) {
    if (searchCache[query] && searchCache[query].length) { recordCommunityAction('discover'); return Promise.resolve(searchCache[query]); }
    var url = API_URL + '/api/search?q=' + encodeURIComponent(query);
    return fetch(url, { signal: signal }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      var tracks = mapTracks(d);
      if (tracks.length) { searchCache[query] = tracks; recordCommunityAction('discover'); }
      return tracks;
    });
  }

  // Обновляем кеш только для последнего актуального запроса.
  function revalidateTracks(query) {
    if (revalidateController) revalidateController.abort();
    revalidateController = new AbortController();
    var controller = revalidateController;
    var url = API_URL + '/api/search?q=' + encodeURIComponent(query);
    fetch(url, { signal: controller.signal }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (d) {
      if (controller !== revalidateController || inputValue() !== query) return;
      var tracks = mapTracks(d);
      if (!tracks.length) return;
      var prev = searchCache[query];
      searchCache[query] = tracks;
      var changed = !prev || JSON.stringify(prev) !== JSON.stringify(tracks);
      if (changed && inputValue() === query) renderSearch();
    }).catch(function (e) {
      if (e && e.name !== 'AbortError') console.warn('[EvuMusic] search refresh:', e);
    });
  }

  function inputValue() { var i = $('#searchInput'); return i ? (i.value || '').trim() : ''; }

  // ===== ФОНОВОЕ ВОССТАНОВЛЕНИЕ =====
  var restorePromises = {};
  var isRestoringAll = false;

  // Recover an unavailable saved SoundCloud track from another full source.
  var alternativeResolvePromises = {};
  async function recoverSoundCloudAlternative(tr, reason) {
    if (!tr || tr.source !== 'soundcloud') return false;
    var key = String(tr.id);
    if (alternativeResolvePromises[key]) return alternativeResolvePromises[key];
    alternativeResolvePromises[key] = (async function () {
      try {
        console.warn('[EvuMusic] resolving SoundCloud favorite from another source:', key, reason || '');
        var duration = parseDuration(tr.dur || tr.duration) || (Number(tr.duration) || 0);
        var params = new URLSearchParams({ title: tr.title || '', artist: tr.artist || '', duration: String(duration), exclude_source: 'soundcloud' });
        var response = await fetch(API_URL + '/api/track/resolve?' + params.toString(), { cache: 'no-store' });
        if (!response.ok) throw new Error('Alternative source HTTP ' + response.status);
        var found = await response.json();
        if (!found || !found.preview || found.full === false || found.source === 'soundcloud') throw new Error('No playable alternative source');
        tr.preview = absUrl(found.preview); tr.preview_url = tr.preview; tr.stream_url = tr.preview;
        tr.source = found.source || tr.source; tr.ext_id = found.ext_id || ''; tr.ym_id = found.ym_id || '';
        tr.duration = found.duration || duration; tr.dur = tr.dur || found.dur || '';
        tr.cover = found.cover ? absUrl(found.cover) : tr.cover; tr.full = true; trackRegistry[key] = tr;
        fetch(API_URL + '/api/update_preview', {
          method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, getAuthHeader()),
          body: JSON.stringify({ id: key, title: tr.title, artist: tr.artist, preview: tr.preview, source: tr.source })
        }).catch(function (e) { console.warn('[EvuMusic] alternative source save failed:', e); });
        if (activeHls) { try { activeHls.destroy(); } catch (e) {} activeHls = null; }
        if (previewAudio) { try { previewAudio.pause(); previewAudio.removeAttribute('src'); previewAudio.load(); } catch (e) {} }
        previewAudio = null; previewTrackId = null; playPreview(tr);
        toast('SoundCloud недоступен — запускаю через другой источник');
        return true;
      } catch (e) { console.warn('[EvuMusic] alternative source recovery failed:', e); return false; }
    })();
    try { return await alternativeResolvePromises[key]; } finally { delete alternativeResolvePromises[key]; }
  }

  async function restorePreview(tr, silent) {
    if (tr.preview) return true;
    if (restorePromises[tr.id]) return await restorePromises[tr.id];
    restorePromises[tr.id] = (async function () {
      if (!silent) toast('Ищу полную версию трека...');
      try {
        var params = new URLSearchParams({ title: tr.title || '', artist: tr.artist || '', duration: String(tr.duration || 0) });
        var response = await fetch(API_URL + '/api/track/resolve?' + params.toString());
        if (!response.ok) {
          var errorData = {}; try { errorData = await response.json(); } catch (_) {}
          throw new Error(errorData.detail || ('Resolve HTTP ' + response.status));
        }
        var newTrack = await response.json();
        if (!newTrack || !newTrack.preview || newTrack.full === false) throw new Error('Full version is unavailable');
        var oldId = tr.id;
        tr.preview = absUrl(newTrack.preview);
        tr.stream_url = tr.preview;
        tr.preview_url = tr.preview;
        tr.cover = newTrack.cover || tr.cover;
        tr.source = newTrack.source || tr.source;
        tr.ext_id = newTrack.ext_id || '';
        tr.ym_id = newTrack.ym_id || '';
        tr.full = true;
        trackRegistry[oldId] = tr;
        fetch(API_URL + '/api/update_preview', {
          method: 'POST',
          headers: Object.assign({ 'Content-Type': 'application/json' }, getAuthHeader()),
          body: JSON.stringify({ id: String(oldId), title: tr.title, artist: tr.artist, preview: tr.preview, source: tr.source })
        }).catch(function (error) { console.warn('[EvuMusic] preview save failed:', error); });
        return true;
      } catch (error) {
        console.warn('[EvuMusic] preview restore failed:', error);
        if (!silent) toast('Не удалось восстановить ссылку на трек');
        return false;
      }
    })();
    try {
      return await restorePromises[tr.id];
    } finally {
      delete restorePromises[tr.id];
    }
  }

  async function restoreMissingPreviews() {
    if (isRestoringAll) return;
    isRestoringAll = true;
    var tracks = (mymusicTab === 'all') ? library : favs;
    var missing = tracks.filter(function(t) { return !t.preview; });
    for (var i = 0; i < missing.length; i++) {
        await restorePreview(missing[i], true);
        await new Promise(r => setTimeout(r, 500));
    }
    isRestoringAll = false;
  }

  // ===== Отрисовка =====
  function isFav(id) { return favs.some(function(f) { return String(f.id) === String(id); }); }
  function playSvg() { return '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5l12 7-12 7V5z"/></svg>'; }
  function pauseSvg() { return '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z"/></svg>'; }
  function loaderSvg() { return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" style="animation: spin 1s linear infinite"><circle cx="12" cy="12" r="10" stroke-opacity="0.25"/><path d="M12 2a10 10 0 0 1 10 10" stroke-linecap="round"/></svg>'; }

  function coverFallback(t) {
    var title = String((t && t.title) || 'Без названия').slice(0, 48); var artist = String((t && t.artist) || 'EvuMusic').slice(0, 42);
    var hash = 0, seed = String((t && t.id) || title + artist);
    for (var i = 0; i < seed.length; i++) hash = ((hash << 5) - hash + seed.charCodeAt(i)) | 0;
    var hue = Math.abs(hash) % 360;
    function xml(v) { return String(v).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;'); }
    function fit(v, max) { return v.length > max ? v.slice(0, max - 1) + '…' : v; }
    var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop stop-color="hsl(' + hue + ',58%,35%)"/><stop offset="1" stop-color="#07111f"/></linearGradient></defs><rect width="600" height="600" rx="48" fill="url(#g)"/><text x="54" y="420" fill="#fff" font-family="Arial,sans-serif" font-size="34" font-weight="700">' + xml(fit(title, 25)) + '</text><text x="56" y="465" fill="#fff" fill-opacity=".72" font-family="Arial,sans-serif" font-size="22">' + xml(fit(artist, 32)) + '</text></svg>';
    return 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent(svg);
  }

  var trackCoverCache = load('evu_track_cover_cache_v6', {}); var coverRequests = {};
  function hydrateTrackCovers(container) {
    container.querySelectorAll('.js-track-cover').forEach(function(img) {
      var title = (img.getAttribute('data-title') || '').trim(); var artist = (img.getAttribute('data-artist') || '').trim(); if (!title) return;
      var key = (title + '|' + artist).toLowerCase();
      img.addEventListener('error', function() { img.onerror = null; img.src = coverFallback({id: img.closest('.track') && img.closest('.track').getAttribute('data-id'), title: title, artist: artist}); }, {once:true});
      if (trackCoverCache[key]) { img.src = trackCoverCache[key]; return; }
      if (coverRequests[key]) return;
      coverRequests[key] = true;
      fetch(API_URL + '/api/track-cover?title=' + encodeURIComponent(title) + '&artist=' + encodeURIComponent(artist || '')).then(function(r) { return r.json(); }).then(function(d) {
        if (!d || !d.cover) return;
        var image = d.cover; trackCoverCache[key] = image; try { save('evu_track_cover_cache_v6', trackCoverCache); } catch(e) {}
        document.querySelectorAll('.js-track-cover[data-title]').forEach(function(el) {
          if (((el.getAttribute('data-title') || '') + '|' + (el.getAttribute('data-artist') || '')).toLowerCase() === key) el.src = image;
        });
        if (previewTrackId) {
            var playingTrack = trackRegistry[previewTrackId];
            if (playingTrack && ((playingTrack.title || '') + '|' + (playingTrack.artist || '')).toLowerCase() === key) {
                playingTrack.cover = image;
                var pc = document.getElementById('playerCover');
                if (pc) { pc.innerHTML = '<img src="' + esc(image) + '" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%">'; pc.style.background = 'none'; }
            }
        }
      }).catch(function() {}).then(function(){ delete coverRequests[key]; });
    });
  }

  function trackHTML(t) {
    var fav = isFav(t.id);
    var ownCover = trackCoverCache[(String(t.title || '') + '|' + String(t.artist || '')).toLowerCase()] || (t.cover ? absUrl(t.cover) : '') || coverFallback(t);
    t.cover = ownCover;
    var cover = '<img class="track__cover track__cover-image js-track-cover" data-title="' + esc(t.title || '') + '" data-artist="' + esc(t.artist || '') + '" src="' + ownCover + '" alt="" loading="lazy">';
    
    return '<div class="track animate-on-scroll" data-id="' + esc(String(t.id)) + '">' + cover +
      '<div class="track__meta"><div class="track__title">' + esc(t.title) + '</div><div class="track__artist">' + esc(t.artist) + (t.dur ? ' · ' + esc(t.dur) : '') + '</div></div>' +
      '<div class="track__actions">' +
      '<button class="track__btn js-play" title="Играть">' + playSvg() + '</button>' +
      '<button class="track__btn js-fav' + (fav ? ' active' : '') + '" title="В избранное">' + (fav ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 20.5s-7.5-4.7-7.5-10A4.2 4.2 0 0 1 12 7.5a4.2 4.2 0 0 1 7.5 3c0 5.3-7.5 10-7.5 10z"/></svg>' : '<svg viewBox="0 0 24 24" fill="none"><path d="M12 20.5s-7.5-4.7-7.5-10A4.2 4.2 0 0 1 12 7.5a4.2 4.2 0 0 1 7.5 3c0 5.3-7.5 10-7.5 10z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>') + '</button>' +
      '<button class="track__btn js-send" title="Отправить в чат"><svg viewBox="0 0 24 24" fill="none"><path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>' +
      '<button class="track__btn js-addpl" title="В плейлист"><svg viewBox="0 0 24 24" fill="none"><path d="M4 7h12M4 12h12M4 17h8" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M18 13.5V9l3 1.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><circle cx="16.5" cy="16" r="2" stroke="currentColor" stroke-width="2"/></svg></button>' +
      '</div></div>';
  }

  var preloadedAudios = {};
  // Лёгкий прогрев HTTP-кеша (только начало файла) — не создаёт Audio-элемент
  var warmedUrls = {};
  function warmUrl(url) {
    if (!url || warmedUrls[url]) return;
    warmedUrls[url] = true;
    fetch(url, { headers: { 'Range': 'bytes=0-131072' }, cache: 'force-cache' }).catch(function(){});
  }
  function preloadAudio(url) {
    if (!url || preloadedAudios[url]) return;
    warmUrl(url);
    var audio = new Audio();
    audio.preload = 'auto';
    audio.src = url;
    preloadedAudios[url] = audio;
  }

  var observer;
  function setupAnimations() {
    if (!('IntersectionObserver' in window)) {
        document.querySelectorAll('.animate-on-scroll').forEach(function(el) { el.classList.add('is-visible'); });
        return;
    }
    if (observer) observer.disconnect();
    observer = new IntersectionObserver(function(entries) {
        entries.forEach(function(entry) {
            if (entry.isIntersecting) {
                entry.target.classList.add('is-visible');
                observer.unobserve(entry.target);
            }
        });
    }, { threshold: 0.1, rootMargin: "0px 0px -20px 0px" });
    document.querySelectorAll('.animate-on-scroll').forEach(function(el) {
        if (!el.classList.contains('is-visible')) observer.observe(el);
    });
  }

  function renderList(container, tracks) { 
    if (!container) return; 
    container.innerHTML = tracks.map(trackHTML).join(''); 
    hydrateTrackCovers(container); 
    updateRowPlayState(); 
    // Прогреваем кеш начала файла для первых треков — play стартует сразу
    // Прогреваем только первые два URL диапазонным запросом. Полная
    // предзагрузка Audio-элементов на каждом поиске создавала лишний трафик
    // и конкурировала с фактическим воспроизведением.
    if (!isMobileAudio) tracks.slice(0, 2).forEach(function(t) { if (t.preview) warmUrl(t.preview); });
    warmSoundCloud(tracks);
    // Наведение на трек = прогрев его ссылки, клик играет без задержки
    container.querySelectorAll('.track').forEach(function(row) {
      var t = trackRegistry[row.getAttribute('data-id')];
      if (t && t.preview) {
        row.addEventListener('mouseenter', function() { warmUrl(t.preview); }, { once: true, passive: true });
      }
    });
    setTimeout(setupAnimations, 50);
  }

  // ===== Страницы =====
  function renderMyMusic() { 
    var tracks = (mymusicTab === 'all') ? library : favs; 
    var title = (mymusicTab === 'all') ? 'Моя музыка' : 'Любимое';
    var titleEl = $('#myPageTitle'); if (titleEl) titleEl.textContent = title;
    var el = $('#myEmpty'); if(el) el.hidden = tracks.length > 0; 
    var c = $('#myCount'); if(c) c.textContent = 'Треков: ' + tracks.length; 
    renderList($('#myList'), tracks); 
    restoreMissingPreviews();
  }

  function renderCollection() { var tracks = library; var el = $('#collEmpty'); if(el) el.hidden = tracks.length > 0; var c = $('#collCount'); if(c) c.textContent = 'Треков: ' + tracks.length; renderList($('#collList'), tracks); }

  function renderSearch() {
    var input = $('#searchInput'); if (!input) return;
    var q = (input.value || '').trim();
    if (searchTab === 'albums') { renderAlbumSearch(q); renderCollection(); return; }

    var empty = $('#searchEmpty');
    var res = $('#searchResults');
    if (!res) { renderCollection(); return; }

    if (searchController) searchController.abort();
    if (revalidateController) revalidateController.abort();
    var reqId = ++searchRequestId;

    if (q.length < 2) {
      res.innerHTML = '';
      if (empty) { empty.hidden = false; empty.innerHTML = '<p>Начни вводить название</p>'; }
      renderCollection();
      return;
    }

    var emptyRetryStarted = false;
    function paint(tracks, finalAttempt) {
      if (reqId !== searchRequestId) return;
      tracks = tracks || [];
      tracks.forEach(registerTrack);
      if (!tracks.length) {
        if (!finalAttempt && !emptyRetryStarted) {
          emptyRetryStarted = true;
          if (empty) { empty.hidden = false; empty.innerHTML = '<p>Проверяю остальные источники…</p>'; }
          res.innerHTML = '<div class="search-hint">Ищу треки…</div>';
          setTimeout(function () {
            if (reqId !== searchRequestId || inputValue() !== q) return;
            var retry = new AbortController();
            searchController = retry;
            fetchTracks(q, retry.signal).then(function (again) { paint(again, true); }).catch(function (error) {
              if (reqId !== searchRequestId || (error && error.name === 'AbortError')) return;
              if (empty) { empty.hidden = false; empty.innerHTML = '<p>Не удалось выполнить поиск</p>'; }
              res.innerHTML = '';
            });
          }, 1100);
          return;
        }
        if (empty) { empty.hidden = false; empty.innerHTML = '<p>Ничего не найдено по «' + esc(q) + '»</p>'; }
        res.innerHTML = '';
        return;
      }
      if (empty) empty.hidden = true;
      renderList(res, tracks);
    }

    var cached = searchCache[q];
    if (cached && cached.length) {
      paint(cached);
      revalidateTracks(q);
    } else {
      // Не очищаем старые результаты во время запроса — интерфейс не прыгает.
      if (!res.children.length) res.innerHTML = '<div class="search-hint">Ищу треки…</div>';
      searchController = new AbortController();
      var controller = searchController;
      fetchTracks(q, controller.signal).then(function (tracks) { paint(tracks, false); }).catch(function (error) {
        if (reqId !== searchRequestId || (error && error.name === 'AbortError')) return;
        if (empty) { empty.hidden = false; empty.innerHTML = '<p>Не удалось выполнить поиск</p>'; }
        if (!res.children.length || res.querySelector('.search-hint')) res.innerHTML = '';
        console.error('[EvuMusic] search failed:', error);
      });
    }
    renderCollection();
  }

  $('#searchInput').addEventListener('input', function () {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(renderSearch, 420);
  });
  $('#searchInput').addEventListener('keydown', function (e) {
    if (e.key === 'Enter') { clearTimeout(searchTimer); renderSearch(); }
  });

  // ===== Альбомы =====
  var albumSearchRequestId = 0;
  function renderAlbumSearch(query) {
    var results = $('#searchResults'); var empty = $('#searchEmpty');
    if (!query) { if(results) results.innerHTML = ''; if(empty) { empty.hidden = false; empty.innerHTML = '<p>Введи название</p>'; } return; }
    var requestId = ++albumSearchRequestId; if(empty) empty.hidden = true;

    function paint(items, fromCache) {
      if (requestId !== albumSearchRequestId || searchTab !== 'albums') return;
      if (!items.length) { if(results) results.innerHTML = ''; if(empty) { empty.hidden = false; empty.innerHTML = '<p>Альбомы не найдены</p>'; } return; }
      if(empty) empty.hidden = true;
      if(results) {
        results.innerHTML = '<div class="search-album-grid">' + items.map(function(a) {
          return '<button class="search-album-card animate-on-scroll" data-deezer-album="' + esc(a.id) + '"><img src="' + esc(absUrl(a.cover || '')) + '" alt="" loading="lazy"><span class="search-album-card__meta"><b>' + esc(a.title || 'Без названия') + '</b><small>' + esc(a.artist || 'Неизвестен') + '</small><small>' + esc(String(a.nb_tracks || a.track_count || 0)) + ' треков</small></span></button>';
        }).join('') + '</div>';
        results.querySelectorAll('[data-deezer-album]').forEach(function(card) { card.addEventListener('click', function() { openAlbumTracks(card.getAttribute('data-deezer-album')); }); });
        setTimeout(setupAnimations, 50);
      }
    }

    var cached = albumCache[query];
    if (cached) {
      // Мгновенно из кеша, затем тихое обновление в фоне
      paint(cached, true);
      fetch(API_URL + '/api/search/albums?q=' + encodeURIComponent(query)).then(function(r) { return r.json(); }).then(function(data) {
        var items = data.albums || [];
        if (items.length) { albumCache[query] = items; if (JSON.stringify(items) !== JSON.stringify(cached)) paint(items); }
      }).catch(function() {});
      return;
    }

    if(results) results.innerHTML = '<div class="search-hint">Ищу альбомы…</div>';
    fetch(API_URL + '/api/search/albums?q=' + encodeURIComponent(query)).then(function(r) { return r.json(); }).then(function(data) {
      var items = data.albums || [];
      if (items.length) albumCache[query] = items;
      paint(items);
    }).catch(function() { if (requestId !== albumSearchRequestId) return; if(results) results.innerHTML = ''; if(empty) { empty.hidden = false; empty.innerHTML = '<p>Ошибка</p>'; } });
  }

  function openAlbumTracks(albumId) {
    var results = $('#searchResults'); var empty = $('#searchEmpty');
    if(results) results.innerHTML = '<div class="search-hint">Загружаю альбом…</div>'; if(empty) empty.hidden = true;

    function render(data) {
      var tracks = (data.tracks || []).map(function(t) {
        var track = { id: 'itunes_' + t.id, title: t.title || 'Без названия', artist: t.artist || '', dur: t.dur || '', cover: absUrl(t.cover || ''), preview: '', duration: t.duration || 0, full: false, source: 'itunes' };
        registerTrack(track); return track;
      });
      if(results) {
        results.innerHTML = '<div class="album-search-detail"><button class="btn-back" id="albumTracksBack">←</button><div class="album-search-heading"><img src="' + esc(absUrl(data.album.cover || '')) + '" alt=""><div><h3>' + esc(data.album.title || 'Альбом') + '</h3><p>' + esc(data.album.artist || '') + '</p></div></div><div class="track-list" id="albumTracksList"></div></div>';
        var db = $('#albumTracksBack'); if(db) db.addEventListener('click', function() { renderAlbumSearch(($('#searchInput').value || '').trim()); });
        renderList($('#albumTracksList'), tracks);
      }
    }

    var cached = albumTracksCache[albumId];
    if (cached) { render(cached); return; }

    fetch(API_URL + '/api/itunes/album/' + encodeURIComponent(albumId)).then(function(r) { return r.json(); }).then(function(data) {
      if (data && data.tracks) albumTracksCache[albumId] = data;
      render(data);
    }).catch(function() { if(results) results.innerHTML = '<p class="search-empty">Ошибка</p>'; });
  }

  // ===== Плейлисты =====
  var addToPlaylistTrackId = null; var activePlIdx = null;

  function openAddToPlaylist(trackId) {
    addToPlaylistTrackId = trackId; var list = $('#playlistPickList');
    var picks = playlists.map(function (p, idx) { return '<button class="playlist-pick-item" data-pl-idx="' + idx + '"><span>🎵</span><b>' + esc(p.name) + '</b><span>' + (p.count || 0) + '</span></button>'; });
    albums.forEach(function (a, idx) { picks.push('<button class="playlist-pick-item" data-album-idx="' + idx + '"><span>💿</span><b>' + esc(a.name) + '</b><span>' + (a.tracks || []).length + '</span></button>'); });
    if(list) list.innerHTML = picks.length ? picks.join('') : '<p class="empty-hint">Пока нет плейлистов</p>';
    var row = $('#plNewRow'); if(row) row.hidden = true; var modal = $('#addToPlaylistModal'); if(modal) modal.hidden = false;
  }
  function closeAddToPlaylist() { var modal = $('#addToPlaylistModal'); if(modal) modal.hidden = true; addToPlaylistTrackId = null; }
  var cAdd = document.getElementById('cancelAddToPlaylist'); if(cAdd) cAdd.addEventListener('click', closeAddToPlaylist);
  
  var crInline = document.getElementById('createPlaylistInline');
  if (crInline) crInline.addEventListener('click', function () { var row = $('#plNewRow'); if(row) row.hidden = false; var inp = $('#plNewInput'); if(inp) inp.focus(); });
  
  async function createPlFromInline() {
    var inp = $('#plNewInput'); if (!inp) return; var name = (inp.value || '').trim();
    if (!name) { toast('Введи название'); return; }
    var btn = $('#plNewSave'); if(btn) btn.disabled = true; var newPl = await apiCreatePlaylist(name); if(btn) btn.disabled = false;
    if (newPl) { playlists.push(newPl); inp.value = ''; var row = $('#plNewRow'); if(row) row.hidden = true; renderPlaylists(); openAddToPlaylist(addToPlaylistTrackId); toast('Плейлист создан'); }
  }
  var plSave = document.getElementById('plNewSave'); if(plSave) plSave.addEventListener('click', createPlFromInline);

  var addMod = document.getElementById('addToPlaylistModal');
  if (addMod) addMod.addEventListener('click', async function (e) {
    var btn = e.target.closest('.playlist-pick-item'); if (!btn) return;
    if (!addToPlaylistTrackId) return; var tr = findTrack(addToPlaylistTrackId); if (!tr) return;
    var albumIdx = btn.hasAttribute('data-album-idx') ? parseInt(btn.getAttribute('data-album-idx'), 10) : -1;
    if (albumIdx >= 0) {
        var target = albums[albumIdx]; if (!target.tracks) target.tracks = [];
        if (!target.tracks.some(function (x) { return String(x.id) === String(tr.id); })) { target.tracks.push(tr); save(ALBUM_KEY, albums); toast('Добавлено'); renderAlbums(); }
        closeAddToPlaylist();
    } else {
        var pl = playlists[parseInt(btn.getAttribute('data-pl-idx'), 10)]; if (!pl) return;
        btn.disabled = true; var success = await apiAddTrackToPlaylist(pl.id, tr); btn.disabled = false;
        if (success) { if(!pl.tracks) pl.tracks = []; if(!pl.tracks.some(function(x){ return String(x.id) === String(tr.id); })) { pl.tracks.push(tr); pl.count = pl.tracks.length; } toast('Добавлено'); renderPlaylists(); closeAddToPlaylist(); }
        else toast('Ошибка');
    }
  });

  // ===== Действия =====
  function findTrack(id) { return trackRegistry[id] || favs.find(function (f) { return String(f.id) === String(id); }) || library.find(function (l) { return String(l.id) === String(id); }); }
  
  async function triggerPlay(row) {
    if (!row) return; var id = row.getAttribute('data-id'); var tr = findTrack(id); if (!tr) return;
    var playBtn = row.querySelector('.js-play');
    
    if (!tr.preview) {
        if (playBtn) playBtn.innerHTML = loaderSvg();
        var restored = await restorePreview(tr, false);
        if (!restored) {
            if (playBtn) playBtn.innerHTML = playSvg();
            return;
        }
    }
    
    if (playBtn) playBtn.innerHTML = loaderSvg();
    queueIds = []; row.parentElement.querySelectorAll('.track').forEach(function (r) { queueIds.push(r.getAttribute('data-id')); }); 
    playPreview(tr);
  }

  var contentEl = document.getElementById('content');
  if (contentEl) contentEl.addEventListener('click', async function (e) {
    var coverEl = e.target.closest('.track__cover'); if (coverEl) { triggerPlay(coverEl.closest('.track')); return; }
    var btn = e.target.closest('.track__btn'); if (!btn) return; var row = btn.closest('.track'); var id = row.getAttribute('data-id'); var tr = findTrack(id);
    
    if (btn.classList.contains('js-play')) triggerPlay(row);
    else if (btn.classList.contains('js-fav')) { if (!tr) return; btn.disabled = true; apiToggleFav(tr, btn).then(function() { btn.disabled = false; }); }
    else if (btn.classList.contains('js-send')) { if (!tr) return; btn.disabled = true; apiSendToChat(tr, btn); setTimeout(function() { btn.disabled = false; }, 500); }
    else if (btn.classList.contains('js-addpl')) { if (!tr) return; openAddToPlaylist(id); }
  });

  function refreshAll() { renderMyMusic(); }

  function renderPlaylists() {
    var grid = $('#playlistGrid'); if (!grid) return; 
    var html = '';
    playlists.forEach(function (p, idx) { 
      html += '<div class="playlist-card animate-on-scroll" data-pl="' + idx + '"><button class="delete-btn js-del-pl" data-id="' + p.id + '" title="Удалить">🗑️</button><span class="playlist-card__plus">🎵</span><b>' + esc(p.name) + '</b><span>' + (p.count || 0) + ' треков</span></div>'; 
    });
    html += '<button class="playlist-card playlist-card--new animate-on-scroll" id="newPlaylistCard"><span class="playlist-card__plus">+</span><b>Новый плейлист</b><span>Добавить плейлист</span></button>'; 
    grid.innerHTML = html;
    
    var newPl = $('#newPlaylistCard'); if(newPl) newPl.addEventListener('click', openPlaylistModal);
    $$('.playlist-card[data-pl]').forEach(function (card) { 
      card.addEventListener('click', function (e) { if (e.target.closest('.js-del-pl')) return; openPlaylist(parseInt(card.getAttribute('data-pl'), 10)); }); 
    });
    grid.querySelectorAll('.js-del-pl').forEach(function(btn) {
      btn.addEventListener('click', function(e) {
        e.stopPropagation(); 
        showConfirm('Удалить этот плейлист?', async function() {
            var plId = btn.getAttribute('data-id');
            var success = await apiDeletePlaylist(plId);
            if (success) { 
                playlists = playlists.filter(function(p) { return p.id != plId; }); 
                renderPlaylists(); 
                toast('Плейлист удален'); 
            } else { 
                toast('Ошибка удаления'); 
            }
        });
      });
    });
    setTimeout(setupAnimations, 50);
  }

  var plBack = $('#plBack'); if (plBack) plBack.addEventListener('click', function () { goPage('playlists'); });
  function openPlaylist(idx) { if (!playlists[idx]) { goPage('playlists'); return; } activePlIdx = idx; renderPlaylistDetail(); goPage('plview'); }
  function renderPlaylistDetail() { var pl = playlists[activePlIdx]; if (!pl) return; var t = $('#plViewTitle'); if(t) t.textContent = pl.name; var tracks = (pl.tracks || []).filter(Boolean); var e = $('#plViewEmpty'); if(e) e.hidden = tracks.length > 0; renderList($('#plViewList'), tracks); }
  function openPlaylistModal() { var inp = $('#playlistNameInput'); if(inp) inp.value = ''; var m = $('#playlistModal'); if(m) m.hidden = false; }
  function closePlaylistModal() { var m = $('#playlistModal'); if(m) m.hidden = true; }
  
  var createPlBtn = $('#btnCreatePlaylist'); if (createPlBtn) createPlBtn.addEventListener('click', openPlaylistModal);
  var cancelPl = $('#cancelPlaylist'); if (cancelPl) cancelPl.addEventListener('click', closePlaylistModal);
  var savePl = $('#savePlaylist'); if (savePl) savePl.addEventListener('click', async function () {
    var inp = $('#playlistNameInput'); if (!inp) return; var name = (inp.value || '').trim(); if (!name) { toast('Введи название'); return; }
    savePl.disabled = true; var newPl = await apiCreatePlaylist(name); savePl.disabled = false;
    if (newPl) { playlists.push(newPl); closePlaylistModal(); renderPlaylists(); toast('Создан'); recordCommunityAction('playlist'); }
  });

  // ===== Альбомы =====
  function renderAlbums() {
    var grid = $('#albumGrid'); if (!grid) return; var e = $('#albumEmpty'); if(e) e.hidden = albums.length > 0;
    grid.innerHTML = albums.map(function (a, idx) { 
      return '<div class="playlist-card animate-on-scroll" data-album="' + idx + '"><button class="delete-btn js-del-album" data-idx="' + idx + '" title="Удалить">🗑️</button><span class="playlist-card__plus">💿</span><b>' + esc(a.name) + '</b><span>' + ((a.tracks || []).length) + ' треков</span></div>'; 
    }).join('');
    
    grid.querySelectorAll('[data-album]').forEach(function (card) { 
      card.addEventListener('click', function (e) { if (e.target.closest('.js-del-album')) return; openAlbum(parseInt(card.dataset.album, 10)); }); 
    });
    grid.querySelectorAll('.js-del-album').forEach(function(btn) {
      btn.addEventListener('click', function(e) {
        e.stopPropagation(); 
        showConfirm('Удалить этот альбом?', function() {
            var idx = parseInt(btn.getAttribute('data-idx'), 10);
            albums.splice(idx, 1);
            save(ALBUM_KEY, albums);
            renderAlbums();
            toast('Альбом удален');
        });
      });
    });
    setTimeout(setupAnimations, 50);
  }
  
  function openAlbum(idx) { if (!albums[idx]) return; activeAlbumIdx = idx; renderAlbumDetail(); goPage('alview'); }
  function renderAlbumDetail() { var a = albums[activeAlbumIdx]; if (!a) return; var t = $('#albumViewTitle'); if(t) t.textContent = a.name; var tracks = (a.tracks || []).filter(Boolean); var e = $('#albumViewEmpty'); if(e) e.hidden = tracks.length > 0; renderList($('#albumViewList'), tracks); }
  function openAlbumModal() { var inp = $('#albumNameInput'); if(inp) inp.value = ''; var m = $('#albumModal'); if(m) m.hidden = false; }
  
  var btnAl = $('#btnCreateAlbum'); if (btnAl) btnAl.addEventListener('click', openAlbumModal);
  var cancelAl = $('#cancelAlbum'); if (cancelAl) cancelAl.addEventListener('click', function () { var m = $('#albumModal'); if(m) m.hidden = true; });
  var saveAl = $('#saveAlbum'); if (saveAl) saveAl.addEventListener('click', function () {
    var inp = $('#albumNameInput'); if (!inp) return; var name = (inp.value || '').trim(); if (!name) { toast('Введи название'); return; }
    if (albums.some(function (a) { return a.name.toLowerCase() === name.toLowerCase(); })) { toast('Уже есть'); return; }
    albums.push({ name: name, tracks: [], createdAt: Date.now() }); save(ALBUM_KEY, albums); var m = $('#albumModal'); if(m) m.hidden = true; renderAlbums(); toast('Создан');
  });
  var alBack = $('#albumBack'); if (alBack) alBack.addEventListener('click', function () { goPage('albums'); });

  // ===== Настройки =====
  var openT = $('#openThemeModal'); if (openT) openT.addEventListener('click', function () { var m = $('#themeModal'); if(m) m.hidden = false; });
  var closeT = $('#closeThemeModal'); if (closeT) closeT.addEventListener('click', function () { var m = $('#themeModal'); if(m) m.hidden = true; });
  var tMod = $('#themeModal'); if (tMod) tMod.addEventListener('click', function (e) { if (e.target === tMod) tMod.hidden = true; });
  $$('.theme-option').forEach(function (b) { b.addEventListener('click', function () { applyTheme(b.getAttribute('data-theme-pick')); toast('Тема: ' + THEME_NAMES[b.getAttribute('data-theme-pick')]); }); });

  var moodWrap = $('#clubMoods');
  if (moodWrap) moodWrap.addEventListener('click', function (event) {
    var button = event.target.closest('[data-mood]');
    if (!button || button.disabled) return;
    button.disabled = true;
    recordCommunityAction('mood', { mood: button.getAttribute('data-mood') }).then(function () { loadCommunity(); });
  });
  var copyInviteButton = $('#clubCopyInvite'); if (copyInviteButton) copyInviteButton.addEventListener('click', copyCommunityInvite);
  var shareInviteButton = $('#clubShareInvite'); if (shareInviteButton) shareInviteButton.addEventListener('click', shareCommunityInvite);
  var btnFeed = $('#btnFeedback'); if (btnFeed) btnFeed.addEventListener('click', function () { window.open('https://t.me/EvuMusic', '_blank'); });
  
  var btnDel = $('#btnDelete'); if (btnDel) btnDel.addEventListener('click', function () { 
      showConfirm('Удалить кабинет?', function () { 
          library = []; favs = []; playlists = []; albums = []; 
          save(ALBUM_KEY, albums); 
          refreshAll(); renderPlaylists(); renderAlbums(); 
          toast('Удалено'); 
      }); 
  });

  // ===== Плеер =====
  var previewAudio = null; var previewTrackId = null; var playerState = { playing: false };
  var activeHls = null;
  var scResolveCache = Object.create(null);
  var scResolvePromises = Object.create(null);
  var hlsLibraryPromise = null;
  var isMobileAudio = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) || (window.Telegram && window.Telegram.WebApp);
  window.__evuAudio = function () { return previewAudio; };

  function resolveSoundCloud(id, forceRefresh) {
    id = String(id);
    if (forceRefresh) { delete scResolveCache[id]; delete scResolvePromises[id]; }
    if (scResolveCache[id]) return Promise.resolve(scResolveCache[id]);
    if (scResolvePromises[id]) return scResolvePromises[id];
    var endpoint = API_URL + '/api/sc/resolve/' + encodeURIComponent(id) + (forceRefresh ? '?refresh=true' : '');
    var requestPromise = fetch(endpoint, { cache: 'no-store' })
      .then(function (r) { if (!r.ok) throw new Error('SoundCloud resolve HTTP ' + r.status); return r.json(); })
      .then(function (data) {
        // An older request must not overwrite a newer forced refresh.
        if (scResolvePromises[id] === requestPromise) {
          scResolveCache[id] = data;
          delete scResolvePromises[id];
        }
        if (!data || !data.url || (data.type !== 'direct' && data.type !== 'hls')) {
          throw new Error('SoundCloud returned an invalid stream response');
        }
        return data;
      })
      .catch(function (error) { if (scResolvePromises[id] === requestPromise) delete scResolvePromises[id]; throw error; });
    scResolvePromises[id] = requestPromise;
    return requestPromise;
  }

  function loadHlsLibrary() {
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsLibraryPromise) return hlsLibraryPromise;
    hlsLibraryPromise = new Promise(function (resolve, reject) {
      var sources = [
        'https://cdn.jsdelivr.net/npm/hls.js@1.5.18/dist/hls.min.js',
        'https://unpkg.com/hls.js@1.5.18/dist/hls.min.js'
      ];
      var index = 0;
      function tryNext() {
        if (window.Hls) { resolve(window.Hls); return; }
        if (index >= sources.length) {
          hlsLibraryPromise = null;
          reject(new Error('Не удалось загрузить hls.js с доступных CDN'));
          return;
        }
        var script = document.createElement('script');
        script.src = sources[index++];
        script.async = true;
        script.onload = function () {
          if (window.Hls) resolve(window.Hls);
          else { script.remove(); tryNext(); }
        };
        script.onerror = function () { script.remove(); tryNext(); };
        document.head.appendChild(script);
      }
      tryNext();
    });
    return hlsLibraryPromise;
  }

  // Загружаем hls.js заранее, а не после нажатия Play.
  // Иначе браузер может потерять пользовательский жест и заблокировать audio.play().
  loadHlsLibrary().catch(function (e) {
    console.warn('[EvuMusic] HLS library preload failed:', e);
  });

  function warmSoundCloud(tracks) {
    (tracks || []).filter(function (t) { return t.source === 'soundcloud'; }).slice(0, 12).forEach(function (t) {
      resolveSoundCloud(String(t.id).replace(/^soundcloud_/, '')).catch(function (e) { console.warn('[EvuMusic] SoundCloud pre-resolve:', e); });
    });
  }

  // Повторно получаем свежую ссылку, если SoundCloud отдал устаревший URL
  // или временно не смог загрузить поток. Не требует повторного выбора трека.
  function retrySoundCloudPlayback(t, retryCount, reason) {
    if (!t || t.source !== 'soundcloud') return false;
    if ((retryCount || 0) >= 1) {
      recoverSoundCloudAlternative(t, reason || 'SoundCloud stream failed').then(function (ok) {
        if (!ok && previewTrackId === String(t.id)) toast('SoundCloud не смог воспроизвести трек, другой источник не найден');
      });
      return true;
    }
    var trackId = String(t.id);
    var scId = String(t.ext_id || trackId.replace(/^soundcloud_/, ''));
    console.warn('[EvuMusic] refreshing failed SoundCloud playback:', scId, reason || '');
    resolveSoundCloud(scId, true).then(function (fresh) {
      if (previewTrackId !== trackId || !fresh || !fresh.url) return;
      if (fresh.type === 'hls') startHlsAudio(fresh.url, t, (retryCount || 0) + 1);
      else startAudio(fresh.url, t, (retryCount || 0) + 1);
    }).catch(function (error) {
      console.error('[EvuMusic] SoundCloud playback refresh failed:', error);
      if (previewTrackId === trackId) recoverSoundCloudAlternative(t, 'SoundCloud refresh failed').then(function (ok) {
        if (!ok && previewTrackId === trackId) toast('SoundCloud не смог воспроизвести трек, другой источник не найден');
      });
    });
    return true;
  }

  function startAudio(url, t, retryCount) {
    retryCount = retryCount || 0;
    if (!url) {
      toast('У этого трека нет ссылки на аудио');
      setPlayingUI(false);
      return;
    }
    if (activeHls) { try { activeHls.destroy(); } catch (e) {} activeHls = null; }
    if (previewAudio) {
      previewAudio.pause();
      previewAudio.onplaying = previewAudio.onwaiting = previewAudio.onerror = null;
      try { previewAudio.removeAttribute('src'); previewAudio.load(); } catch (e) {}
    }
    previewTrackId = String(t.id);
    previewAudio = (!isMobileAudio && preloadedAudios[url]) || new Audio();
    delete preloadedAudios[url];
    var audio = previewAudio;
    audio.preload = isMobileAudio ? 'metadata' : 'auto';
    audio.setAttribute('playsinline', '');
    audio.setAttribute('webkit-playsinline', '');
    audio.volume = volume / 100;
    var absoluteUrl = new URL(url, window.location.href).href;
    audio.src = absoluteUrl;
    try { audio.load(); audio.currentTime = 0; } catch (e) {}
    showPlayer(t);
    setPlayingUI(false);
    var activeRow = $$('.track').find(function (row) { return row.getAttribute('data-id') === previewTrackId; });
    if (activeRow) {
      var playButton = activeRow.querySelector('.js-play');
      if (playButton) playButton.innerHTML = loaderSvg();
    }
    audio.onwaiting = function () {
      if (previewAudio !== audio) return;
      setPlayingUI(false);
      var row = $$('.track').find(function (item) { return item.getAttribute('data-id') === previewTrackId; });
      var button = row && row.querySelector('.js-play');
      if (button) button.innerHTML = loaderSvg();
    };
    audio.onplaying = function () {
      if (previewAudio === audio) setPlayingUI(true);
    };
    audio.onerror = function () {
      if (previewAudio !== audio) return;
      var code = audio.error ? audio.error.code : 0;
      setPlayingUI(false);
      if (retrySoundCloudPlayback(t, retryCount, 'audio element error ' + code)) return;
      var messages = {
        1: 'Загрузка аудио отменена',
        2: 'Проблема сети при загрузке трека',
        3: 'Не удалось декодировать аудио',
        4: 'Источник не отдал поддерживаемый аудиоформат'
      };
      toast(messages[code] || 'Не удалось загрузить трек');
    };
    bindPlayerProgress(audio, t);
    audio.onended = function () {
      if (previewAudio !== audio) return;
      var progress = $('#playerProgress');
      if (progress) progress.style.width = '0%';
      var idx = queueIds.indexOf(previewTrackId);
      if (idx >= 0 && idx < queueIds.length - 1) {
        var nextTrack = trackRegistry[queueIds[idx + 1]] || findTrack(queueIds[idx + 1]);
        if (nextTrack && nextTrack.preview) { playPreview(nextTrack); return; }
      }
      setPlayingUI(false);
    };
    audio.onpause = function () {
      if (previewAudio === audio && !audio.ended) setPlayingUI(false);
    };
    var playPromise;
    try {
      playPromise = audio.play();
    } catch (error) {
      setPlayingUI(false);
      toast('Браузер не смог запустить воспроизведение');
      console.error('[EvuMusic] audio.play failed:', error);
      return;
    }
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(function (error) {
        if (previewAudio !== audio) return;
        setPlayingUI(false);
        console.error('[EvuMusic] audio.play rejected:', error);
        toast(error && error.name === 'NotAllowedError'
          ? 'Браузер заблокировал запуск. Нажми Play ещё раз'
          : 'Не удалось запустить трек. Проверь соединение');
      });
    }
  }

  function startHlsAudio(url, t, retryCount) {
    retryCount = retryCount || 0;
    if (!url) { toast('Ссылка на HLS-поток не найдена'); return; }
    if (activeHls) { try { activeHls.destroy(); } catch (e) {} activeHls = null; }
    if (previewAudio) {
      previewAudio.pause();
      previewAudio.onplaying = previewAudio.onwaiting = previewAudio.onerror = null;
      try { previewAudio.removeAttribute('src'); previewAudio.load(); } catch (e) {}
    }

    previewTrackId = String(t.id);
    var audio = new Audio();
    previewAudio = audio;
    audio.preload = 'auto';
    audio.setAttribute('playsinline', '');
    audio.setAttribute('webkit-playsinline', '');
    audio.volume = volume / 100;
    showPlayer(t);
    setPlayingUI(false);
    bindPlayerProgress(audio, t);
    audio.onended = function () {
      if (previewAudio !== audio) return;
      var bar = $('#playerProgress'); if (bar) bar.style.width = '0%';
      var idx = queueIds.indexOf(previewTrackId);
      if (idx >= 0 && idx < queueIds.length - 1) {
        var nextTrack = trackRegistry[queueIds[idx + 1]] || findTrack(queueIds[idx + 1]);
        if (nextTrack && nextTrack.preview) { playPreview(nextTrack); return; }
      }
      setPlayingUI(false);
    };

    audio.onplaying = function () { if (previewAudio === audio) { setPlayingUI(true); updatePlayerProgress(audio, t, true); } };
    audio.onwaiting = function () { if (previewAudio === audio) setPlayingUI(false); };
    // HLS.js controls the MediaSource pipeline. Browsers can emit a transient
    // media-element error while hls.js is still loading/recovering the manifest
    // or first segment. Do not show a false error or start a competing retry.
    var hlsJsOwnsMedia = false;
    audio.onerror = function () {
      if (previewAudio !== audio) return;
      if (hlsJsOwnsMedia) {
        console.warn('[EvuMusic] transient media-element error while hls.js is active; waiting for HLS recovery');
        return;
      }
      setPlayingUI(false);
      var err = audio.error;
      console.error('[EvuMusic] native HLS media element error:', err && { code: err.code, message: err.message, src: audio.currentSrc });
      if (retrySoundCloudPlayback(t, retryCount, 'native HLS media error')) return;
      toast(err && err.code === 4 ? 'Браузер не поддерживает кодек этого HLS-потока' : 'Не удалось загрузить HLS-поток');
    };

    var absoluteUrl = new URL(url, window.location.href).href;
    var nativeHls = '';
    try { nativeHls = audio.canPlayType('application/vnd.apple.mpegurl') || audio.canPlayType('application/x-mpegURL'); } catch (e) {}

    // Safari/iOS: native HLS is more reliable than MediaSource in WKWebView.
    if (nativeHls) {
      audio.src = absoluteUrl;
      try { audio.load(); } catch (e) {}
      var nativePromise;
      try { nativePromise = audio.play(); }
      catch (e) { console.error('[EvuMusic] native HLS play:', e); toast('Нажми Play ещё раз для запуска'); return; }
      if (nativePromise && nativePromise.catch) nativePromise.catch(function (e) {
        if (previewAudio !== audio) return;
        console.error('[EvuMusic] native HLS play rejected:', e);
        toast(e && e.name === 'NotAllowedError' ? 'Браузер ждёт нажатия Play' : 'Не удалось начать HLS-воспроизведение');
      });
      return;
    }

    function attachHls(Hls) {
      if (previewAudio !== audio) return;
      if (!Hls || !Hls.isSupported()) {
        console.error('[EvuMusic] HLS.js/MSE unsupported', { mse: !!window.MediaSource, ua: navigator.userAgent });
        toast('В этом браузере нет поддержки HLS/MSE. Попробуй другой источник');
        return;
      }

      hlsJsOwnsMedia = true;
      var recoveredMedia = false;
      var recoveredNetwork = false;
      var hls = new Hls({
        enableWorker: false,
        lowLatencyMode: false,
        backBufferLength: 30,
        maxBufferLength: 20,
        maxMaxBufferLength: 40,
        startFragPrefetch: true,
        manifestLoadingTimeOut: 20000,
        manifestLoadingMaxRetry: 4,
        levelLoadingTimeOut: 20000,
        levelLoadingMaxRetry: 4,
        fragLoadingTimeOut: 30000,
        fragLoadingMaxRetry: 5,
        xhrSetup: function (xhr) { xhr.withCredentials = false; }
      });
      activeHls = hls;

      hls.on(Hls.Events.ERROR, function (_event, data) {
        if (!data || previewAudio !== audio) return;
        if (!data.fatal) {
          console.warn('[EvuMusic] recoverable HLS event:', data.details || data.type || data);
          return;
        }
        console.error('[EvuMusic] fatal HLS error:', data);
        if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !recoveredNetwork) {
          recoveredNetwork = true;
          try { hls.startLoad(); return; } catch (e) { console.error('[EvuMusic] HLS network recovery failed:', e); }
        }
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !recoveredMedia) {
          recoveredMedia = true;
          try { hls.recoverMediaError(); return; } catch (e) { console.error('[EvuMusic] HLS media recovery failed:', e); }
        }
        setPlayingUI(false);
        try { hls.destroy(); } catch (e) {}
        if (activeHls === hls) activeHls = null;
        // SoundCloud occasionally returns a transient/stale HLS manifest on the
        // first request. Refresh it once and rebuild the player instead of
        // forcing the user to select another track and come back.
        if (retryCount < 1 && t.source === 'soundcloud') {
          var retryId = String(t.ext_id || String(t.id).replace(/^soundcloud_/, ''));
          console.warn('[EvuMusic] retrying SoundCloud HLS with a fresh manifest:', retryId);
          setTimeout(function () {
            if (previewTrackId !== String(t.id)) return;
            resolveSoundCloud(retryId, true).then(function (fresh) {
              if (previewTrackId !== String(t.id)) return;
              if (fresh && fresh.url) startHlsAudio(fresh.url, t, retryCount + 1);
              else throw new Error('Fresh HLS URL is empty');
            }).catch(function (retryError) {
              console.error('[EvuMusic] HLS refresh retry failed:', retryError);
              if (previewTrackId === String(t.id)) toast('Не удалось загрузить HLS-поток. Нажми Play ещё раз');
            });
          }, 500);
          return;
        }
        if (t.source === 'soundcloud') {
          retrySoundCloudPlayback(t, retryCount + 1, 'fatal HLS error: ' + (data.details || data.type || 'unknown'));
          return;
        }
        var detail = data.details || data.type || 'unknown';
        toast(data.type === Hls.ErrorTypes.NETWORK_ERROR
          ? 'Не удалось загрузить сегменты HLS (ошибка сети)'
          : 'HLS: ошибка декодирования потока (' + detail + ')');
      });

      hls.on(Hls.Events.MEDIA_ATTACHED, function () {
        if (previewAudio !== audio) return;
        hls.loadSource(absoluteUrl);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, function () {
        if (previewAudio !== audio) return;
        // First play attempt is made in the original click handler below. If the
        // browser deferred it until MediaSource opened, retry once when ready.
        if (audio.paused) {
          var p;
          try { p = audio.play(); } catch (e) { console.warn('[EvuMusic] HLS delayed play:', e); return; }
          if (p && p.catch) p.catch(function (e) {
            if (previewAudio === audio) {
              console.warn('[EvuMusic] HLS delayed play blocked:', e);
              if (e && e.name === 'NotAllowedError') toast('Нажми Play ещё раз, чтобы разрешить запуск');
            }
          });
        }
      });

      hls.attachMedia(audio);
      // The MediaSource is attached synchronously. Starting play here preserves
      // the user gesture on desktop browsers; MANIFEST_PARSED retries if needed.
      var playPromise;
      try { playPromise = audio.play(); }
      catch (e) { console.warn('[EvuMusic] initial HLS play deferred:', e); }
      if (playPromise && playPromise.catch) playPromise.catch(function (e) {
        if (previewAudio === audio) console.warn('[EvuMusic] initial HLS play rejected:', e);
      });
    }

    if (window.Hls) {
      attachHls(window.Hls);
    } else {
      loadHlsLibrary().then(attachHls).catch(function (e) {
        console.error('[EvuMusic] HLS library unavailable:', e);
        if (previewAudio === audio) toast('Не удалось загрузить HLS-модуль. Обнови страницу');
      });
    }
  }

  function playPreview(t) {
    if (!t || !t.preview) {
      toast('Ссылка на аудио не найдена');
      return;
    }
    if (previewAudio && previewTrackId === String(t.id) && previewAudio.error) {
      if (activeHls) { try { activeHls.destroy(); } catch (e) {} activeHls = null; }
      previewAudio = null;
      previewTrackId = null;
    }
    if (previewAudio && previewTrackId === String(t.id)) {
      if (previewAudio.paused) {
        var resumePromise = previewAudio.play();
        if (resumePromise && resumePromise.catch) {
          resumePromise.catch(function (error) {
            console.error('[EvuMusic] resume failed:', error);
            toast(error && error.name === 'NotSupportedError' ? 'Источник отдал неподдерживаемый аудиоформат' : 'Не удалось продолжить воспроизведение');
          });
        }
      } else {
        previewAudio.pause();
      }
      return;
    }
    recordCommunityAction('listen');
    var key = ((t.title || '') + '|' + (t.artist || '')).toLowerCase();
    if (trackCoverCache[key]) t.cover = trackCoverCache[key];
    if (t.source === 'soundcloud') {
      var scId = String(t.ext_id || String(t.id).replace(/^soundcloud_/, ''));
      if (scResolveCache[scId]) {
        var resolved = scResolveCache[scId];
        if (resolved.type === 'hls') startHlsAudio(resolved.url, t);
        else startAudio(resolved.url || t.preview, t);
      } else {
        previewTrackId = String(t.id);
        showPlayer(t);
        setPlayingUI(false);
        toast('Подготавливаю аудио…');
        resolveSoundCloud(scId).then(function (resolved) {
          if (previewTrackId && previewTrackId !== String(t.id)) return;
          // Continue automatically when possible; if autoplay policy blocks it,
          // the player remains selected and the user can tap Play once more.
          if (resolved.type === 'hls') startHlsAudio(resolved.url, t);
          else startAudio(resolved.url || t.preview, t);
        }).catch(function (e) {
          console.warn('[EvuMusic] SoundCloud resolve failed; retrying with fresh metadata:', e);
          resolveSoundCloud(scId, true).then(function (fresh) {
            if (previewTrackId && previewTrackId !== String(t.id)) return;
            if (fresh.type === 'hls') startHlsAudio(fresh.url, t);
            else startAudio(fresh.url || t.preview, t);
          }).catch(function (retryError) {
            console.error('[EvuMusic] SoundCloud resolve retry failed:', retryError);
            if (previewTrackId === String(t.id)) recoverSoundCloudAlternative(t, 'SoundCloud resolve failed').then(function (ok) {
              if (!ok && previewTrackId === String(t.id)) toast('SoundCloud не смог подготовить трек, другой источник не найден');
            });
          });
        });
      }
      return;
    }
    startAudio(t.preview, t);
  }

  function setPlayingUI(on) {
    playerState.playing = on; 
    var ip = $('#iconPlay'); if(ip) ip.toggleAttribute('hidden', on); 
    var ipa = $('#iconPause'); if(ipa) ipa.toggleAttribute('hidden', !on); 
    var pl = $('#player'); if(pl) pl.classList.toggle('is-playing', on); 
    updateRowPlayState();
  }
  
  function updateRowPlayState() { 
    $$('.track').forEach(function (r) { 
      var b = r.querySelector('.track__btn.js-play'); 
      if (!b) return; 
      var cur = !!(onPlaying() && previewTrackId && r.getAttribute('data-id') === previewTrackId); 
      r.classList.toggle('is-current', cur); 
      if (cur) {
          if (b.innerHTML !== loaderSvg()) b.innerHTML = pauseSvg();
      } else {
          b.innerHTML = playSvg();
      }
    }); 
  }
  
  function onPlaying() { return !!playerState.playing; }
  
  function showPlayer(t) {
    var pc = $('#playerContainer'); if(pc) pc.hidden = false;
    var pl = $('#player'); if(pl) pl.hidden = false; 
    var pt = $('#playerTitle'); if(pt) pt.textContent = t.title; 
    var pa = $('#playerArtist'); if(pa) pa.textContent = t.artist; 
    var c = $('#playerCover');
    if (c) { 
        var key = ((t.title || '') + '|' + (t.artist || '')).toLowerCase();
        var art = trackCoverCache[key] || t.cover || ''; 
        if (art) { c.innerHTML = '<img src="' + esc(art) + '" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:50%">'; c.style.background = 'none'; } 
        else { c.innerHTML = ''; c.style.background = coverColor(String(t.id).length + (t.title || '').length); c.textContent = coverLetter(t.title); } 
    }
    setPlayingUI(true);
  }
  function stopPreview() { if (activeHls) { try { activeHls.destroy(); } catch (e) {} activeHls = null; } if (previewAudio) { previewAudio.pause(); previewAudio = null; previewTrackId = null; } }

  var queueIds = []; function queueTracks() { return queueIds.map(function (id) { return trackRegistry[id] || favs.find(function (f) { return String(f.id) === id; }); }).filter(Boolean); }
  var pPrev = $('#playerPrev'); if (pPrev) pPrev.addEventListener('click', function () { if (!previewAudio || !previewTrackId) return; var q = queueTracks(); var idx = q.findIndex(function (t) { return String(t.id) === String(previewTrackId); }); if (idx > 0) { playPreview(q[idx - 1]); return; } try { previewAudio.currentTime = 0; } catch (e) {} if (previewAudio.paused) { previewAudio.play().catch(function () {}); } var p = $('#playerProgress'); if(p) p.style.width = '0%'; setPlayingUI(true); });
  var pNext = $('#playerNext'); if (pNext) pNext.addEventListener('click', function () { if (!previewTrackId) return; var q = queueTracks(); var idx = q.findIndex(function (t) { return String(t.id) === String(previewTrackId); }); if (idx >= 0 && idx < q.length - 1) { playPreview(q[idx + 1]); } else if (q.length) { playPreview(q[0]); } });

  var seekEl = $('#playerSeek');
  function seekByPoint(clientX) { 
    if (!seekEl) return; 
    var r = seekEl.getBoundingClientRect(); if (!r.width) return; 
    var p = Math.min(1, Math.max(0, (clientX - r.left) / r.width)); 
    var pr = $('#playerProgress'); if(pr) pr.style.width = (p * 100) + '%'; 
    if (previewAudio) {
        var tr = findTrack(previewTrackId);
        var dur = playerDuration(previewAudio, tr);
        if (dur > 0) {
          try { previewAudio.currentTime = p * dur; } catch (e) { console.warn('[EvuMusic] seek failed:', e); }
        }
    }
  }
  function seekStart(clientX) { if (!previewAudio) return; seekDrag = true; var pr = $('#playerProgress'); if(pr) pr.classList.add('dragging'); seekByPoint(clientX); setPlayingUI(true); }
  if (seekEl) { seekEl.addEventListener('mousedown', function (e) { e.preventDefault(); seekStart(e.clientX); }); seekEl.addEventListener('touchstart', function (e) { seekStart(e.touches[0].clientX); }, { passive: true }); }
  window.addEventListener('mousemove', function (e) { if (seekDrag) seekByPoint(e.clientX); });
  window.addEventListener('mouseup', function () { if (seekDrag) { seekDrag = false; var pr = $('#playerProgress'); if(pr) pr.classList.remove('dragging'); } });
  window.addEventListener('touchmove', function (e) { if (seekDrag && e.touches[0]) seekByPoint(e.touches[0].clientX); });
  window.addEventListener('touchend', function () { if (seekDrag) { seekDrag = false; var pr = $('#playerProgress'); if(pr) pr.classList.remove('dragging'); } });

  var pToggle = $('#playerToggle'); if (pToggle) pToggle.addEventListener('click', function () { if (previewAudio) { if (previewAudio.paused) { var p = previewAudio.play(); if (p && p.catch) p.catch(function (error) { setPlayingUI(false); console.error('[EvuMusic] toggle play failed:', error); toast(error && error.name === 'NotSupportedError' ? 'Источник отдал неподдерживаемый аудиоформат' : 'Не удалось продолжить воспроизведение'); }); } else { previewAudio.pause(); setPlayingUI(false); } return; } setPlayingUI(false); });

  var volume = 100; var lastVolume = 100;
  try { var savedVol = parseInt(localStorage.getItem('evu_volume') || '100', 10); if (savedVol >= 0 && savedVol <= 100) volume = savedVol; if (volume > 0) lastVolume = volume; } catch (e) {}
  function applyVolume(v) { var val = Math.max(0, Math.min(100, parseInt(v, 10) || 0)); if (previewAudio) previewAudio.volume = val / 100; var slider = $('#playerVolume'); if (slider) { slider.value = val; slider.style.setProperty('--vol', val + '%'); } var ivo = $('#iconVolOn'); if(ivo) ivo.toggleAttribute('hidden', val === 0); var ivf = $('#iconVolOff'); if(ivf) ivf.toggleAttribute('hidden', val !== 0); try { localStorage.setItem('evu_volume', String(val)); } catch (e) {} }
  applyVolume(volume);
  var vSlider = $('#playerVolume'); if (vSlider) vSlider.addEventListener('input', function () { volume = parseInt(this.value, 10); if (volume > 0) lastVolume = volume; applyVolume(volume); });
  var muteBtn = $('#playerMute'); if (muteBtn) muteBtn.addEventListener('click', function () { if (volume > 0) { lastVolume = volume; volume = 0; } else { volume = lastVolume || 100; } applyVolume(volume); });
  var closeBtn = $('#playerClose'); if (closeBtn) closeBtn.addEventListener('click', function () { stopPreview(); playerState.playing = false; var pc = $('#playerContainer'); if(pc) pc.hidden = true; var pl = $('#player'); if(pl) pl.hidden = true; var pr = $('#playerProgress'); if(pr) pr.style.width = '0%'; });

  // ===== Обязательная проверка подписки на Telegram-канал =====
  var subscriptionGate = document.getElementById('subscriptionGate');
  var subscriptionStatus = document.getElementById('subscriptionStatus');
  var subscriptionButton = document.getElementById('checkSubscriptionBtn');
  var appInitialized = false;
  var subscriptionCheckInProgress = false;

  function setSubscriptionMessage(message) {
    if (subscriptionStatus) subscriptionStatus.textContent = message;
  }

  function lockForSubscription(message) {
    document.body.classList.add('subscription-locked');
    if (subscriptionGate) subscriptionGate.hidden = false;
    if (message) setSubscriptionMessage(message);
    if (appInitialized) {
      try { stopPreview(); } catch (e) {}
      try { setPlayingUI(false); } catch (e) {}
    }
  }

  async function checkSubscription() {
    if (subscriptionCheckInProgress) return false;
    subscriptionCheckInProgress = true;

    if (subscriptionButton) {
      subscriptionButton.disabled = true;
      subscriptionButton.textContent = 'Проверяем…';
    }
    setSubscriptionMessage('Проверяем подписку на @EvuMusic…');

    try {
      if (!TG || !TG.initData) {
        lockForSubscription('Открой EvuMusic через Telegram, чтобы подтвердить подписку.');
        return false;
      }

      var response = await fetch(API_URL + '/api/check-subscription', {
        method: 'GET',
        headers: getAuthHeader(),
        cache: 'no-store'
      });
      var result = await response.json().catch(function () { return {}; });

      if (response.ok && result.subscribed === true) {
        if (subscriptionGate) subscriptionGate.hidden = true;
        document.body.classList.remove('subscription-locked');

        if (!appInitialized) {
          appInitialized = true;
          renderPlaylists();
          renderAlbums();
          loadUserData();
          loadCommunity();
        }
        return true;
      }

      if (response.status === 403 || result.subscribed === false) {
        lockForSubscription('Подписка не найдена. Подпишись на канал и нажми «Проверить подписку».');
      } else {
        lockForSubscription('Не удалось проверить подписку. Проверь подключение и попробуй ещё раз.');
      }
      return false;

    } catch (error) {
      console.error('[EvuMusic] subscription check failed:', error);
      lockForSubscription('Не удалось связаться с сервером. Попробуй проверить подписку ещё раз.');
      return false;

    } finally {
      subscriptionCheckInProgress = false;
      if (subscriptionButton) {
        subscriptionButton.disabled = false;
        subscriptionButton.textContent = 'Проверить подписку';
      }
    }
  }

  if (subscriptionButton) {
    subscriptionButton.addEventListener('click', function () {
      checkSubscription();
    });
  }

  // Проверка при каждом открытии, а также периодически пока Mini App открыто.
  checkSubscription();
  window.setInterval(function () {
    if (document.visibilityState === 'visible') checkSubscription();
  }, 60000);
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && appInitialized) checkSubscription();
  });
})();
