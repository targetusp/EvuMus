(function () {
  'use strict';
  var $ = function (s, root) { return (root || document).querySelector(s); };
  var $$ = function (s, root) { return Array.prototype.slice.call((root || document).querySelectorAll(s)); };
  var esc = function (value) { return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) { return ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]); }); };
  var toast = function (message) { var node = $('#toast'); if (!node) return; node.textContent = message; node.hidden = false; clearTimeout(node._evuTimer); node._evuTimer = setTimeout(function () { node.hidden = true; }, 2400); };
  var STORE = { tap:'evu_tap_v1', health:'evu_health_v1', habits:'evu_habits_v1', quiz:'evu_quiz_v1', ai:'evu_ai_history_v1', reaction:'evu_reaction_best_v1' };
  var todayKey = function (offset) { var d = new Date(); d.setDate(d.getDate() + (offset || 0)); return d.getFullYear() + '-' + String(d.getMonth()+1).padStart(2,'0') + '-' + String(d.getDate()).padStart(2,'0'); };
  function read(key, fallback) { try { var value = JSON.parse(localStorage.getItem(key)); return value == null ? fallback : value; } catch (e) { return fallback; } }
  function write(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { toast('Недостаточно места в хранилище браузера'); } }
  function setText(selector, value) { var node = $(selector); if (node) node.textContent = value; }
  function setPage(page) {
    var target = $('#page-' + page);
    if (!target) return;
    $$('.page').forEach(function (node) { node.classList.toggle('active', node === target); });
    $$('.nav__item[data-page]').forEach(function (node) { node.classList.toggle('active', node.getAttribute('data-page') === page); });
    var content = $('.content'); if (content) content.scrollTop = 0;
  }
  var initialized = {};
  document.addEventListener('click', function (event) {
    var nav = event.target.closest && event.target.closest('.nav__item[data-page]');
    if (!nav) return;
    var page = nav.getAttribute('data-page');
    window.setTimeout(function () { initPage(page); }, 0);
  });
  function initPage(page) {
    if (page === 'tap') renderTap();
    if (page === 'games' && !initialized.games) { initialized.games = true; startMemory(); renderRps(); }
    if (page === 'health') renderHealth();
    if (page === 'habits') renderHabits();
    if (page === 'quiz' && !initialized.quiz) initialized.quiz = true;
    if (page === 'memes' && !initialized.memes) { initialized.memes = true; loadMemes(); }
    if (page === 'ai') { renderAiHistory(); loadAiStatus(); }
  }

  // ---------------- TAP GAME ----------------
  var tap = read(STORE.tap, null);
  function createTapState() { return { coins:0, energy:500, maxEnergy:500, tapPower:1, autoLevel:0, powerLevel:0, energyLevel:0, lastEnergyAt:Date.now(), lastDaily:'', dailyStreak:0, lastAutoAt:Date.now() }; }
  if (!tap || typeof tap !== 'object') tap = createTapState();
  function refillTap() {
    var now = Date.now();
    var elapsed = Math.max(0, now - Number(tap.lastEnergyAt || now));
    var gained = Math.floor(elapsed / 1500);
    if (gained > 0) { tap.energy = Math.min(tap.maxEnergy, tap.energy + gained); tap.lastEnergyAt = Number(tap.lastEnergyAt || now) + gained * 1500; }
    else if (!tap.lastEnergyAt) tap.lastEnergyAt = now;
    var autoElapsed = Math.min(3600, Math.max(0, (now - Number(tap.lastAutoAt || now)) / 1000));
    if (autoElapsed > 0 && tap.autoLevel > 0) tap.coins += autoElapsed * tap.autoLevel;
    if (autoElapsed > 0) tap.lastAutoAt = now;
  }
  function tapSave() { tap.lastEnergyAt = Number(tap.lastEnergyAt || Date.now()); tap.lastAutoAt = Date.now(); write(STORE.tap, tap); }
  function tapCost(type) {
    if (type === 'power') return Math.floor(50 * Math.pow(1.65, Number(tap.powerLevel || 0)));
    if (type === 'auto') return Math.floor(150 * Math.pow(1.8, Number(tap.autoLevel || 0)));
    return Math.floor(250 * Math.pow(1.9, Number(tap.energyLevel || 0)));
  }
  function renderTap() {
    if (!$('#page-tap')) return;
    refillTap();
    setText('#tapCoins', Math.floor(tap.coins).toLocaleString('ru-RU'));
    setText('#tapPowerLabel', '+' + tap.tapPower);
    setText('#tapEnergyLabel', Math.floor(tap.energy) + ' / ' + tap.maxEnergy);
    setText('#tapPassiveLabel', String(tap.autoLevel));
    var bar = $('#tapEnergyBar'); if (bar) bar.style.width = (tap.maxEnergy ? tap.energy / tap.maxEnergy * 100 : 0) + '%';
    setText('#tapLevelLabel', 'Уровень ' + (1 + tap.powerLevel + tap.autoLevel + tap.energyLevel));
    setText('#tapPowerCost', 'Цена: ' + tapCost('power').toLocaleString('ru-RU'));
    setText('#tapAutoCost', 'Цена: ' + tapCost('auto').toLocaleString('ru-RU'));
    setText('#tapEnergyCost', 'Цена: ' + tapCost('energy').toLocaleString('ru-RU'));
    ['power','auto','energy'].forEach(function (type) { var button = $('#tap' + (type === 'power' ? 'Power' : type === 'auto' ? 'Auto' : 'Energy') + 'Upgrade'); if (button) button.disabled = tap.coins < tapCost(type); });
    var daily = $('#tapDailyReward'); if (daily) { daily.disabled = tap.lastDaily === todayKey(); daily.innerHTML = daily.disabled ? '✅ Бонус уже получен' : '🎁 Забрать ежедневный бонус <b>+100</b>'; }
    var hint = $('#tapHint'); if (hint) hint.textContent = tap.energy > 0 ? 'Нажимай на монету — энергия восстановится со временем' : 'Энергия закончилась. Она постепенно восстановится.';
    tapSave();
  }
  function floatTap(text, x, y) {
    var stage = $('.evu-tap-stage'); if (!stage) return;
    var node = document.createElement('span'); node.className = 'evu-tap-float'; node.textContent = text;
    var rect = stage.getBoundingClientRect(); node.style.left = (x ? x - rect.left : rect.width/2) + 'px'; node.style.top = (y ? y - rect.top : rect.height/2) + 'px'; stage.appendChild(node); setTimeout(function () { node.remove(); }, 850);
  }
  var tapCoin = $('#tapCoinButton'); if (tapCoin) tapCoin.addEventListener('click', function (event) {
    refillTap();
    if (tap.energy <= 0) { renderTap(); toast('Энергия восстанавливается'); return; }
    tap.energy -= 1; tap.coins += tap.tapPower; tap.lastEnergyAt = Date.now();
    tapSave(); renderTap();
    var coin = $('.evu-coin-inner', tapCoin); if (coin) { coin.classList.remove('tap-hit'); void coin.offsetWidth; coin.classList.add('tap-hit'); }
    floatTap('+' + tap.tapPower, event.clientX, event.clientY);
  });
  [['power','tapPowerUpgrade'],['auto','tapAutoUpgrade'],['energy','tapEnergyUpgrade']].forEach(function (entry) {
    var button = $('#' + entry[1]); if (!button) return;
    button.addEventListener('click', function () {
      refillTap(); var cost = tapCost(entry[0]); if (tap.coins < cost) { toast('Не хватает монет'); return; }
      tap.coins -= cost;
      if (entry[0] === 'power') { tap.powerLevel++; tap.tapPower++; }
      if (entry[0] === 'auto') tap.autoLevel++;
      if (entry[0] === 'energy') { tap.energyLevel++; tap.maxEnergy += 100; tap.energy = Math.min(tap.maxEnergy, tap.energy + 100); }
      tapSave(); renderTap(); toast('Улучшение куплено!');
    });
  });
  var dailyTap = $('#tapDailyReward'); if (dailyTap) dailyTap.addEventListener('click', function () {
    if (tap.lastDaily === todayKey()) return;
    tap.dailyStreak = tap.lastDaily === todayKey(-1) ? Number(tap.dailyStreak || 0) + 1 : 1;
    tap.lastDaily = todayKey(); var bonus = 100 + Math.min(150, (tap.dailyStreak - 1) * 10); tap.coins += bonus;
    tapSave(); renderTap(); toast('Ежедневный бонус: +' + bonus + ' EVU');
  });
  window.setInterval(function () { if ($('#page-tap') && $('#page-tap').classList.contains('active')) renderTap(); else { refillTap(); tapSave(); } }, 1500);

  // ---------------- MINI GAMES ----------------
  var memoryDeck = [], memoryOpen = [], memoryMatched = [], memoryMoves = 0, memoryLocked = false;
  function startMemory() {
    var grid = $('#memoryGrid'); if (!grid) return;
    var icons = ['🎧','🎮','🌙','🔥','🍀','⚡','🚀','💎'];
    memoryDeck = icons.concat(icons).sort(function () { return Math.random() - .5; });
    memoryOpen = []; memoryMatched = []; memoryMoves = 0; memoryLocked = false;
    setText('#memoryMoves','0 ходов'); setText('#memoryStatus','Найди 8 пар, чтобы победить.');
    grid.innerHTML = memoryDeck.map(function (_icon, index) { return '<button class="evu-memory-card" type="button" data-memory-index="' + index + '" aria-label="Открыть карточку">?</button>'; }).join('');
  }
  function flipMemory(index, button) {
    if (memoryLocked || memoryMatched.indexOf(index) >= 0 || memoryOpen.indexOf(index) >= 0) return;
    memoryOpen.push(index); button.classList.add('is-open'); button.textContent = memoryDeck[index];
    if (memoryOpen.length < 2) return;
    memoryMoves++; setText('#memoryMoves',memoryMoves + (memoryMoves === 1 ? ' ход' : ' ходов'));
    var first = memoryOpen[0], second = memoryOpen[1];
    if (memoryDeck[first] === memoryDeck[second]) {
      memoryMatched.push(first,second); memoryOpen = [];
      [first,second].forEach(function (n) { var card = $('[data-memory-index="' + n + '"]', $('#memoryGrid')); if (card) card.classList.add('is-matched'); });
      if (memoryMatched.length === memoryDeck.length) setText('#memoryStatus','Все пары найдены за ' + memoryMoves + ' ходов. Красиво! 🎉');
    } else {
      memoryLocked = true; setTimeout(function () {
        [first,second].forEach(function (n) { var card = $('[data-memory-index="' + n + '"]', $('#memoryGrid')); if (card) { card.classList.remove('is-open'); card.textContent = '?'; } });
        memoryOpen = []; memoryLocked = false;
      }, 720);
    }
  }
  var memoryGrid = $('#memoryGrid'); if (memoryGrid) memoryGrid.addEventListener('click', function (event) { var card = event.target.closest('[data-memory-index]'); if (card) flipMemory(Number(card.getAttribute('data-memory-index')), card); });
  var memoryRestart = $('#memoryRestart'); if (memoryRestart) memoryRestart.addEventListener('click', startMemory);
  $$('.evu-game-tab').forEach(function (button) { button.addEventListener('click', function () {
    $$('.evu-game-tab').forEach(function (item) { item.classList.toggle('active', item === button); });
    $$('.evu-game-panel').forEach(function (panel) { var active = panel.id === 'game-' + button.dataset.gameTab; panel.hidden = !active; panel.classList.toggle('active',active); });
  }); });
  var reactionTimer = null, reactionStartAt = 0, reactionState = 'idle';
  var reactionBest = Number(read(STORE.reaction, 0) || 0);
  function renderReactionBest() { setText('#reactionBest', reactionBest ? 'Рекорд: ' + reactionBest + ' мс' : 'Рекорд: —'); }
  renderReactionBest();
  var reactionStart = $('#reactionStart'), reactionPad = $('#reactionPad');
  if (reactionStart) reactionStart.addEventListener('click', function () {
    clearTimeout(reactionTimer); reactionState = 'waiting';
    if (reactionPad) { reactionPad.dataset.state = 'waiting'; }
    setText('#reactionLabel','Жди зелёный…'); setText('#reactionSubLabel','Не нажимай раньше времени'); reactionStart.disabled = true;
    reactionTimer = setTimeout(function () { reactionState = 'ready'; reactionStartAt = performance.now(); if (reactionPad) reactionPad.dataset.state = 'ready'; setText('#reactionLabel','ЖМИ!'); setText('#reactionSubLabel','Сейчас!'); }, 1200 + Math.random()*2600);
  });
  if (reactionPad) reactionPad.addEventListener('click', function () {
    if (reactionState === 'waiting') { clearTimeout(reactionTimer); reactionState = 'idle'; reactionPad.dataset.state = 'idle'; setText('#reactionLabel','Слишком рано!'); setText('#reactionSubLabel','Попробуй ещё раз'); if (reactionStart) reactionStart.disabled = false; return; }
    if (reactionState !== 'ready') return;
    var ms = Math.round(performance.now() - reactionStartAt); reactionState = 'idle'; reactionPad.dataset.state = 'idle';
    setText('#reactionLabel',ms + ' мс'); setText('#reactionSubLabel',ms < 220 ? 'Молниеносно! ⚡' : ms < 320 ? 'Отличная реакция!' : 'Можно быстрее — ещё раунд?');
    if (!reactionBest || ms < reactionBest) { reactionBest = ms; write(STORE.reaction,reactionBest); renderReactionBest(); }
    if (reactionStart) reactionStart.disabled = false;
  });
  var rpsWins = 0, rpsLosses = 0;
  var rpsNames = { rock:'Камень', paper:'Бумага', scissors:'Ножницы' };
  function renderRps() { setText('#rpsScore',rpsWins + ' : ' + rpsLosses); }
  function playRps(choice) {
    var choices = ['rock','paper','scissors'], bot = choices[Math.floor(Math.random()*3)];
    var result = choice === bot ? 'Ничья 🤝' : ((choice === 'rock' && bot === 'scissors') || (choice === 'scissors' && bot === 'paper') || (choice === 'paper' && bot === 'rock')) ? 'Ты победил! 🎉' : 'Evu выиграл 😎';
    if (result.indexOf('Ты победил') === 0) rpsWins++; else if (result.indexOf('Evu выиграл') === 0) rpsLosses++;
    setText('#rpsResult','Ты: ' + rpsNames[choice] + ' · Evu: ' + rpsNames[bot] + ' — ' + result); renderRps();
  }
  $$('.evu-rps-choices [data-rps]').forEach(function (button) { button.addEventListener('click', function () { playRps(button.dataset.rps); }); });
  var rpsReset = $('#rpsReset'); if (rpsReset) rpsReset.addEventListener('click', function () { rpsWins = 0; rpsLosses = 0; renderRps(); setText('#rpsResult','Выбирай свой ход'); });

  // ---------------- HEALTH TRACKER (LOCAL ONLY) ----------------
  var healthData = read(STORE.health, {});
  function healthRecord(date) { if (!healthData[date]) healthData[date] = { water:0, sleep:'', steps:'', activity:'', mood:0 }; return healthData[date]; }
  function saveHealth() { write(STORE.health, healthData); }
  function renderHealth() {
    var record = healthRecord(todayKey());
    setText('#healthTodayLabel',new Date().toLocaleDateString('ru-RU',{weekday:'long',day:'numeric',month:'long'}));
    setText('#healthWaterLabel',Math.min(12,Number(record.water||0)) + ' / 8 стаканов');
    var glasses = $('#healthWaterGlasses'); if (glasses) glasses.innerHTML = Array.from({length:8},function(_,i){ return '<button type="button" data-water="' + (i+1) + '" class="' + (Number(record.water||0) > i ? 'is-filled' : '') + '" aria-label="' + (i+1) + ' стаканов">💧</button>'; }).join('');
    var waterBar = $('#healthWaterProgress'); if (waterBar) waterBar.style.width = Math.min(100,Number(record.water||0)/8*100) + '%';
    [['#healthSleep','sleep'],['#healthSteps','steps'],['#healthActivity','activity']].forEach(function(pair){ var input=$(pair[0]); if(input && document.activeElement !== input) input.value = record[pair[1]] == null ? '' : record[pair[1]]; });
    $$('#healthMoodPicks [data-mood-score]').forEach(function(button){ button.classList.toggle('selected',Number(button.dataset.moodScore)===Number(record.mood)); });
    setText('#healthMoodText',record.mood ? ['','Тяжёлый день','Не очень','Нормально','Хорошо','Отлично'][Number(record.mood)] : 'Отметь состояние');
    renderHealthWeek();
  }
  function renderHealthWeek() {
    var chart = $('#healthWeekChart'); if (!chart) return;
    var days = []; for (var i=6;i>=0;i--) { var d = new Date(); d.setDate(d.getDate()-i); var key=todayKey(-i), rec=healthRecord(key); days.push({key:key,label:d.toLocaleDateString('ru-RU',{weekday:'short'}),water:Number(rec.water||0),activity:Number(rec.activity||0)}); }
    chart.innerHTML = days.map(function(day){ var value=Math.min(100,Math.max(day.water/8,day.activity/45)*100); return '<div class="evu-week-day"><div class="evu-week-bar"><span style="height:' + value + '%"></span></div><small>' + esc(day.label) + '</small></div>'; }).join('');
    var avg = days.reduce(function(sum,day){return sum+day.water;},0)/7; setText('#healthWeekSummary',avg.toFixed(1).replace('.',',') + ' стакана воды в день');
  }
  var waterWrap = $('#healthWaterGlasses'); if (waterWrap) waterWrap.addEventListener('click',function(event){ var b=event.target.closest('[data-water]'); if(!b)return; healthRecord(todayKey()).water=Number(b.dataset.water); saveHealth(); renderHealth(); });
  [['healthSleep','sleep'],['healthSteps','steps'],['healthActivity','activity']].forEach(function(pair){ var input=$('#'+pair[0]); if(input) input.addEventListener('change',function(){ var max=pair[1]==='sleep'?24:pair[1]==='steps'?100000:1440; var value=Math.max(0,Math.min(max,Number(input.value)||0)); healthRecord(todayKey())[pair[1]]=value; input.value=value || ''; saveHealth(); renderHealthWeek(); }); });
  var moods = $('#healthMoodPicks'); if (moods) moods.addEventListener('click',function(event){ var b=event.target.closest('[data-mood-score]'); if(!b)return; healthRecord(todayKey()).mood=Number(b.dataset.moodScore); saveHealth(); renderHealth(); });

  // ---------------- HABITS ----------------
  var habits = read(STORE.habits, []); if (!Array.isArray(habits)) habits=[];
  function habitStreak(habit) {
    var count=0, offset=habit.checkins && habit.checkins[todayKey()] ? 0 : 1;
    for(var i=0;i<370;i++){ var key=todayKey(-(i+offset)); if(habit.checkins && habit.checkins[key]) count++; else break; }
    return count;
  }
  function renderHabits() {
    var list=$('#habitList'); if(!list)return;
    var done=habits.filter(function(h){return h.checkins && h.checkins[todayKey()];}).length;
    setText('#habitDoneCount',done+' / '+habits.length); var pct=habits.length?Math.round(done/habits.length*100):0; setText('#habitProgressPercent',pct+'%');
    var ring=$('#habitProgressRing'); if(ring)ring.style.background='conic-gradient(var(--accent) '+pct+'%, var(--card-2) 0)';
    list.innerHTML=habits.length?habits.map(function(h){var checked=!!(h.checkins&&h.checkins[todayKey()]);return '<article class="evu-habit-card '+(checked?'is-done':'')+'"><button class="evu-habit-check" data-habit-check="'+esc(h.id)+'" type="button" aria-label="Отметить привычку">'+(checked?'✓':'')+'</button><span class="evu-habit-emoji">'+esc(h.emoji||'🌱')+'</span><div class="evu-habit-body"><b>'+esc(h.name)+'</b><small>🔥 '+habitStreak(h)+' '+(habitStreak(h)===1?'день подряд':'дней подряд')+'</small></div><button class="evu-habit-delete" data-habit-delete="'+esc(h.id)+'" type="button" aria-label="Удалить привычку">×</button></article>';}).join(''):'<div class="evu-feature-placeholder">Пока нет привычек. Добавь первую маленькую цель сверху 🌱</div>';
  }
  var habitForm=$('#habitAddForm'); if(habitForm)habitForm.addEventListener('submit',function(event){event.preventDefault();var input=$('#habitNameInput'),name=(input.value||'').trim();if(!name)return;if(habits.length>=30){toast('Можно добавить не больше 30 привычек');return;}habits.unshift({id:(window.crypto&&crypto.randomUUID)?crypto.randomUUID():String(Date.now())+Math.random().toString(16).slice(2),name:name,emoji:$('#habitEmojiInput').value,createdAt:todayKey(),checkins:{}});write(STORE.habits,habits);input.value='';renderHabits();toast('Привычка добавлена');});
  var habitList=$('#habitList'); if(habitList)habitList.addEventListener('click',function(event){var check=event.target.closest('[data-habit-check]'),del=event.target.closest('[data-habit-delete]');if(check){var h=habits.find(function(x){return x.id===check.dataset.habitCheck;});if(!h)return;h.checkins=h.checkins||{};if(h.checkins[todayKey()])delete h.checkins[todayKey()];else h.checkins[todayKey()]=true;write(STORE.habits,habits);renderHabits();}else if(del){habits=habits.filter(function(x){return x.id!==del.dataset.habitDelete;});write(STORE.habits,habits);renderHabits();}});

  // ---------------- QUIZ: Open Trivia DB ----------------
  var quizQuestions=[], quizIndex=0, quizScore=0, quizAnswered=false, quizLastRequest=0;
  function decodeHtml(value){var area=document.createElement('textarea');area.innerHTML=String(value||'');return area.value;}
  function shuffle(items){return items.map(function(x){return {x:x,r:Math.random()};}).sort(function(a,b){return a.r-b.r;}).map(function(o){return o.x;});}
  async function startQuiz(){var start=$('#quizStart');if(Date.now()-quizLastRequest<5000){toast('Подожди несколько секунд перед новой викториной');return;}quizLastRequest=Date.now();if(start){start.disabled=true;start.textContent='Загружаем вопросы…';}
    var params=new URLSearchParams({amount:'10',type:'multiple',encode:'url3986'});var cat=$('#quizCategory').value,diff=$('#quizDifficulty').value;if(cat)params.set('category',cat);if(diff)params.set('difficulty',diff);
    try{var response=await fetch('https://opentdb.com/api.php?'+params.toString(),{cache:'no-store'});if(!response.ok)throw new Error('network');var data=await response.json();if(data.response_code!==0||!Array.isArray(data.results)||!data.results.length)throw new Error('no questions');quizQuestions=data.results.map(function(q){var question=decodeURIComponent(q.question),correct=decodeURIComponent(q.correct_answer),incorrect=q.incorrect_answers.map(decodeURIComponent);return {question:question,correct:correct,answers:shuffle([correct].concat(incorrect)),category:decodeURIComponent(q.category)};});quizIndex=0;quizScore=0;renderQuizQuestion();$('#quizConfig').hidden=true;$('#quizResult').hidden=true;$('#quizStage').hidden=false;
    }catch(e){toast('Не удалось загрузить вопросы. Попробуй чуть позже.');}finally{if(start){start.disabled=false;start.textContent='Начать викторину · 10 вопросов';}}
  }
  function renderQuizQuestion(){var q=quizQuestions[quizIndex];if(!q)return;quizAnswered=false;setText('#quizProgressText','Вопрос '+(quizIndex+1)+' / '+quizQuestions.length);setText('#quizScoreText',quizScore+' баллов');setText('#quizQuestion',q.question);var bar=$('#quizProgressBar');if(bar)bar.style.width=((quizIndex)/quizQuestions.length*100)+'%';var answers=$('#quizAnswers');if(answers)answers.innerHTML=q.answers.map(function(a){return '<button type="button" data-quiz-answer="'+esc(a)+'">'+esc(a)+'</button>';}).join('');setText('#quizFeedback','');var next=$('#quizNext');if(next)next.hidden=true;}
  function chooseQuizAnswer(answer,button){if(quizAnswered)return;quizAnswered=true;var q=quizQuestions[quizIndex],correct=answer===q.correct;if(correct)quizScore++;$$('[data-quiz-answer]',$('#quizAnswers')).forEach(function(node){node.disabled=true;if(node.dataset.quizAnswer===q.correct)node.classList.add('is-correct');else if(node===button)node.classList.add('is-wrong');});setText('#quizFeedback',correct?'Верно! Отличная работа 🎉':'Не совсем. Правильный ответ: '+q.correct);setText('#quizScoreText',quizScore+' баллов');var next=$('#quizNext');if(next){next.hidden=false;next.textContent=quizIndex===quizQuestions.length-1?'Посмотреть результат':'Следующий вопрос';}}
  function finishQuiz(){var stage=$('#quizStage');if(stage)stage.hidden=true;var result=$('#quizResult');if(result)result.hidden=false;var pct=quizScore/quizQuestions.length;setText('#quizResultTitle',pct===1?'Безупречно!':pct>=.7?'Очень хороший результат!':pct>=.4?'Неплохо, есть куда расти!':'Хорошая попытка!');setText('#quizFinalScore',quizScore+' / '+quizQuestions.length);setText('#quizResultDesc','Ты ответил правильно на '+Math.round(pct*100)+'% вопросов. Попробуй другую тему или сложность.');}
  var quizStart=$('#quizStart');if(quizStart)quizStart.addEventListener('click',startQuiz);var quizAnswers=$('#quizAnswers');if(quizAnswers)quizAnswers.addEventListener('click',function(event){var b=event.target.closest('[data-quiz-answer]');if(b)chooseQuizAnswer(b.dataset.quizAnswer,b);});var quizNext=$('#quizNext');if(quizNext)quizNext.addEventListener('click',function(){if(!quizAnswered)return;if(quizIndex<quizQuestions.length-1){quizIndex++;renderQuizQuestion();}else finishQuiz();});var quizAgain=$('#quizAgain');if(quizAgain)quizAgain.addEventListener('click',function(){$('#quizResult').hidden=true;$('#quizConfig').hidden=false;});

  // ---------------- MEMES: backend proxy, NSFW/spoiler filtered ----------------
  var memeCache=[];
  async function loadMemes(){var grid=$('#memeGrid');if(!grid)return;grid.innerHTML='<div class="evu-feature-placeholder">Загружаем свежие мемы…</div>';var category=$('#memeCategory').value||'memes';try{var headers={};var tg=window.Telegram&&window.Telegram.WebApp;if(tg&&tg.initData)headers.Authorization=tg.initData;var response=await fetch('/api/memes?category='+encodeURIComponent(category),{headers:headers,cache:'no-store'});if(!response.ok)throw new Error('unavailable');var data=await response.json();memeCache=Array.isArray(data.memes)?data.memes:[];if(!memeCache.length)throw new Error('empty');grid.innerHTML=memeCache.map(function(m){var url=String(m.url||'');var host='';try{var u=new URL(url);host=u.hostname;}catch(e){}if(!/^https:$/.test((function(){try{return new URL(url).protocol;}catch(e){return '';}})())||!(/(^|\.)(redd\.it|imgur\.com)$/i.test(host)))return '';return '<article class="evu-meme-card"><a href="'+esc(m.postLink||'#')+'" target="_blank" rel="noopener noreferrer"><img src="'+esc(url)+'" loading="lazy" referrerpolicy="no-referrer" alt="Мем из r/'+esc(m.subreddit||'memes')+'"><span class="evu-meme-title">'+esc(m.title||'Мем')+'</span></a><div class="evu-meme-meta"><span>r/'+esc(m.subreddit||'memes')+'</span><b>⬆ '+Number(m.ups||0).toLocaleString('ru-RU')+'</b></div></article>';}).join('')||'<div class="evu-feature-placeholder">Не нашлось подходящих мемов. Попробуй другую подборку.</div>';}catch(e){grid.innerHTML='<div class="evu-feature-placeholder">Лента временно недоступна. Проверь соединение и попробуй снова.</div>';}}
  var memeRefresh=$('#memeRefresh');if(memeRefresh)memeRefresh.addEventListener('click',loadMemes);var memeCategory=$('#memeCategory');if(memeCategory)memeCategory.addEventListener('change',loadMemes);

  // ---------------- AI CHAT: AI Horde anonymous public access ----------------
  var aiHistory=read(STORE.ai,[]);if(!Array.isArray(aiHistory))aiHistory=[];
  function appendAiMessage(role,content){var chat=$('#aiChat');if(!chat)return;var welcome=$('.evu-ai-welcome',chat);if(welcome)welcome.remove();var line=document.createElement('div');line.className='evu-ai-line '+(role==='user'?'is-user':'is-assistant');var avatar=document.createElement('span');avatar.className='evu-ai-avatar';avatar.textContent=role==='user'?'Я':'✦';var body=document.createElement('div');body.className='evu-ai-bubble';var text=document.createElement('p');text.textContent=content;body.appendChild(text);line.appendChild(avatar);line.appendChild(body);chat.appendChild(line);chat.scrollTop=chat.scrollHeight;}
  function renderAiHistory(){var chat=$('#aiChat');if(!chat)return;chat.innerHTML='';if(!aiHistory.length){var welcome=document.createElement('div');welcome.className='evu-ai-welcome';welcome.innerHTML='<span>✦</span><b>Привет! Я Evu AI</b><p>Могу помочь придумать идею, разобраться с кодом, составить план или просто поболтать. Что сделаем?</p>';chat.appendChild(welcome);return;}aiHistory.slice(-30).forEach(function(item){appendAiMessage(item.role,item.content);});}
  async function loadAiStatus(){
    var tg=window.Telegram&&window.Telegram.WebApp;
    if(!tg||!tg.initData)return;
    try{
      var response=await fetch('/api/ai/status',{headers:{'Authorization':tg.initData},cache:'no-store'});
      if(!response.ok)return;
      var data=await response.json();
      var text=data.available
        ? 'Анонимная очередь активна · '+Number(data.workers||0)+' свободных воркеров · лимит '+Number(data.daily_limit||12)+'/сутки'
        : 'Анонимный режим · сейчас нет свободных моделей';
      setText('#aiStatusText',text);
    }catch(e){setText('#aiStatusText','Анонимный режим · статус очереди временно неизвестен');}
  }
  var aiBusy=false;
  async function sendAiMessage(message){message=String(message||'').trim();if(!message||aiBusy)return;aiBusy=true;var send=$('#aiSend'),input=$('#aiInput');if(send)send.disabled=true;if(input)input.disabled=true;aiHistory.push({role:'user',content:message});aiHistory=aiHistory.slice(-30);write(STORE.ai,aiHistory);appendAiMessage('user',message);var chat=$('#aiChat'),pending=document.createElement('div');pending.className='evu-ai-pending';pending.textContent='Evu AI думает…';if(chat){chat.appendChild(pending);chat.scrollTop=chat.scrollHeight;}setText('#aiStatusText','Ожидание ответа от открытой модели…');
    try{var tg=window.Telegram&&window.Telegram.WebApp;if(!tg||!tg.initData)throw new Error('Открой Evu через Telegram Mini App, чтобы авторизовать запрос.');var response=await fetch('/api/ai/chat',{method:'POST',headers:{'Content-Type':'application/json','Authorization':tg.initData},body:JSON.stringify({messages:aiHistory.slice(-12)})});var data=await response.json().catch(function(){return {};});if(!response.ok)throw new Error(data.detail||'AI-сервис временно недоступен');var answer=String(data.reply||'').trim();if(!answer)throw new Error('Модель вернула пустой ответ');aiHistory.push({role:'assistant',content:answer});aiHistory=aiHistory.slice(-30);write(STORE.ai,aiHistory);if(pending)pending.remove();appendAiMessage('assistant',answer);setText('#aiStatusText','Ответ сгенерирован через AI Horde · бесплатно');
    }catch(error){if(pending)pending.remove();var msg=error.message||'Не удалось получить ответ';appendAiMessage('assistant','Не получилось ответить: '+msg+' Попробуй ещё раз через минуту.');setText('#aiStatusText','Сервис может быть перегружен');}
    finally{aiBusy=false;if(send)send.disabled=false;if(input){input.disabled=false;input.value='';input.focus();}}
  }
  var aiForm=$('#aiForm');if(aiForm)aiForm.addEventListener('submit',function(event){event.preventDefault();sendAiMessage($('#aiInput').value);});
  $$('#aiPrompts [data-ai-prompt]').forEach(function(button){button.addEventListener('click',function(){sendAiMessage(button.dataset.aiPrompt);});});
  var aiClear=$('#aiClearChat');if(aiClear)aiClear.addEventListener('click',function(){if(!confirm('Очистить историю чата Evu AI на этом устройстве?'))return;aiHistory=[];write(STORE.ai,aiHistory);renderAiHistory();});
  var aiInput=$('#aiInput');if(aiInput)aiInput.addEventListener('keydown',function(event){if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();if(aiForm)aiForm.requestSubmit();}});

  // ---------------- PLANNER: local tasks, notes and Pomodoro ----------------
  var plannerTasks = read('evu_planner_tasks_v1', []);
  if (!Array.isArray(plannerTasks)) plannerTasks = [];
  var plannerTaskList = $('#plannerTaskList');
  function plannerSaveTasks(){ write('evu_planner_tasks_v1', plannerTasks); }
  function renderPlannerTasks(){
    if(!plannerTaskList)return;
    var done=plannerTasks.filter(function(t){return !!t.done;}).length;
    setText('#plannerTaskCount',plannerTasks.length+' задач · '+done+' готово');
    if(!plannerTasks.length){plannerTaskList.innerHTML='<p class="evu-feature-placeholder">Пока пусто. Добавь первую задачу и разбей большой план на маленькие шаги.</p>';return;}
    plannerTaskList.innerHTML=plannerTasks.slice().sort(function(a,b){return Number(a.done)-Number(b.done)||Number(a.createdAt)-Number(b.createdAt);}).map(function(task){return '<div class="evu-task-row '+(task.done?'is-done':'')+'" data-task-id="'+esc(task.id)+'"><button class="evu-task-check" type="button" data-task-toggle="'+esc(task.id)+'" aria-label="Отметить задачу">'+(task.done?'✓':'')+'</button><span>'+esc(task.text)+'</span><button class="evu-task-remove" type="button" data-task-remove="'+esc(task.id)+'" aria-label="Удалить задачу">×</button></div>';}).join('');
  }
  var plannerForm=$('#plannerTaskForm');
  if(plannerForm)plannerForm.addEventListener('submit',function(event){event.preventDefault();var input=$('#plannerTaskInput'),value=String(input.value||'').trim();if(!value)return;plannerTasks.push({id:String(Date.now())+'-'+Math.random().toString(36).slice(2,7),text:value,done:false,createdAt:Date.now()});plannerSaveTasks();renderPlannerTasks();input.value='';input.focus();});
  if(plannerTaskList)plannerTaskList.addEventListener('click',function(event){var toggle=event.target.closest('[data-task-toggle]'),remove=event.target.closest('[data-task-remove]');if(toggle){plannerTasks=plannerTasks.map(function(task){return task.id===toggle.dataset.taskToggle?Object.assign({},task,{done:!task.done}):task;});plannerSaveTasks();renderPlannerTasks();}else if(remove){plannerTasks=plannerTasks.filter(function(task){return task.id!==remove.dataset.taskRemove;});plannerSaveTasks();renderPlannerTasks();}});
  var clearDone=$('#plannerClearDone');if(clearDone)clearDone.addEventListener('click',function(){plannerTasks=plannerTasks.filter(function(task){return !task.done;});plannerSaveTasks();renderPlannerTasks();});
  var notes=$('#plannerNotes');if(notes){notes.value=String(read('evu_planner_notes_v1','')||'');var notesSaveTimer=null;notes.addEventListener('input',function(){setText('#plannerNotesStatus','Сохраняем…');clearTimeout(notesSaveTimer);notesSaveTimer=setTimeout(function(){write('evu_planner_notes_v1',notes.value);setText('#plannerNotesStatus','Сохранено локально');},250);});}
  var focusState=read('evu_focus_timer_v1',{mode:'focus',remaining:25*60*1000,endsAt:0,running:false,sessions:0});
  var focusTimer=null;
  function focusDuration(){return focusState.mode==='break'?5*60*1000:25*60*1000;}
  function saveFocus(){write('evu_focus_timer_v1',focusState);}
  function stopFocusTimer(){if(focusTimer){clearInterval(focusTimer);focusTimer=null;}}
  function paintFocus(){var remaining=focusState.running?Math.max(0,focusState.endsAt-Date.now()):Math.max(0,focusState.remaining);var seconds=Math.ceil(remaining/1000);setText('#focusClock',String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0'));var progress=$('#focusProgress');if(progress)progress.style.width=(100*(1-remaining/focusDuration()))+'%';setText('#focusSessions',String(focusState.sessions||0));$$('[data-focus-mode]').forEach(function(btn){btn.classList.toggle('is-active',btn.dataset.focusMode===focusState.mode);});var start=$('#focusStart');if(start)start.textContent=focusState.running?'Пауза':'Начать';}
  function finishFocus(){stopFocusTimer();focusState.running=false;focusState.remaining=focusDuration();if(focusState.mode==='focus'){focusState.sessions=Number(focusState.sessions||0)+1;focusState.mode='break';toast('Фокус завершён! Время немного отдохнуть 🍅');}else{focusState.mode='focus';toast('Перерыв окончен. Готов к новой сессии?');}focusState.remaining=focusDuration();focusState.endsAt=0;saveFocus();paintFocus();}
  function tickFocus(){var left=focusState.endsAt-Date.now();if(left<=0){finishFocus();return;}focusState.remaining=left;paintFocus();saveFocus();}
  function startFocus(){if(focusState.running){focusState.remaining=Math.max(0,focusState.endsAt-Date.now());focusState.running=false;focusState.endsAt=0;stopFocusTimer();saveFocus();paintFocus();return;}focusState.remaining=Math.max(0,Number(focusState.remaining)||focusDuration());if(focusState.remaining<=0)focusState.remaining=focusDuration();focusState.endsAt=Date.now()+focusState.remaining;focusState.running=true;saveFocus();paintFocus();stopFocusTimer();focusTimer=setInterval(tickFocus,250);}
  var focusStart=$('#focusStart');if(focusStart)focusStart.addEventListener('click',startFocus);
  var focusReset=$('#focusReset');if(focusReset)focusReset.addEventListener('click',function(){stopFocusTimer();focusState.running=false;focusState.remaining=focusDuration();focusState.endsAt=0;saveFocus();paintFocus();});
  $$('[data-focus-mode]').forEach(function(btn){btn.addEventListener('click',function(){stopFocusTimer();focusState.mode=btn.dataset.focusMode;focusState.running=false;focusState.remaining=focusDuration();focusState.endsAt=0;saveFocus();paintFocus();});});
  if(focusState.running){if(focusState.endsAt>Date.now()){focusState.remaining=focusState.endsAt-Date.now();focusTimer=setInterval(tickFocus,250);}else{finishFocus();}}
  renderPlannerTasks();paintFocus();

})();
