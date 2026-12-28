// Mot mystère, Bataille d'équipes et Boss collectif
const Modes = (() => {
  const $ = id => document.getElementById(id);
  const TEAMS = [{ name: 'Rouges', color: '#ef4444' }, { name: 'Bleus', color: '#3b82f6' }];
  let cells = [], hp = 0, maxHp = 0, clueTimer = null, shown = 0;
  const mode = () => $('setting-mode') ? $('setting-mode').value : 'race';

  function start(players, total) {
    cells = Array(25).fill(null);
    maxHp = hp = Math.max(1, Math.ceil(players.length * total * 0.7));
    const teams = {};
    players.forEach((p, i) => {
      p.team = mode() === 'teams' ? i % 2 : null;
      p.lastCorrect = false;
      if (p.team !== null) teams[p.id] = TEAMS[p.team];
    });
    return { teams };
  }

  // ---- Mot mystère ----
  function startClues(q, send) {
    stopClues();
    shown = 0;
    if (!q.clues) return;
    const reveal = () => {
      if (shown >= q.clues.length) return;
      shown++;
      const list = q.clues.slice(0, shown);
      showClues(q.text, list);
      send('clue', { text: q.text, clues: list });
    };
    clueTimer = setTimeout(() => { reveal(); clueTimer = setInterval(reveal, 12000); }, 800);
  }
  function stopClues() { clearTimeout(clueTimer); clearInterval(clueTimer); }
  function showClues(title, list) {
    const el = $('question-text');
    if (el) el.textContent = title + '\n' + list.map((c, i) => `Indice ${i + 1} : ${c}`).join('\n');
  }
  const revealed = () => shown;
  const cluePoints = player => Math.max(40, 100 - 20 * (Math.max(1, player.clueAt || 1) - 1));

  // ---- Écran entre deux questions ----
  function between(players, total, done) {
    if (mode() === 'teams') return board(players, total, done);
    if (mode() === 'boss') return boss(players, done);
    Enhance.showRace(players, total, done);
  }
  function screen(html, done) {
    const el = document.createElement('div');
    el.className = 'kk-overlay';
    el.innerHTML = html + '<button class="btn btn-primary lg">Continuer</button>';
    el.querySelector('button').onclick = () => { el.remove(); done(); };
    document.body.appendChild(el);
    return el;
  }
  function board(players, total, done) {
    const perTeam = Math.max(1, Math.ceil(13 / total));
    const fresh = [];
    const order = Math.random() < 0.5 ? [0, 1] : [1, 0];
    order.forEach(t => {
      const members = players.filter(p => p.team === t);
      if (!members.length) return;
      // conquête proportionnelle au taux de réussite, même si les équipes sont inégales
      let gain = Math.round(members.filter(p => p.lastCorrect).length / members.length * perTeam);
      while (gain-- > 0) {
        const free = cells.map((c, i) => c === null ? i : -1).filter(i => i >= 0);
        if (!free.length) break;
        const near = free.filter(i => cells.some((c, j) => c === t && Math.abs(i % 5 - j % 5) + Math.abs(Math.floor(i / 5) - Math.floor(j / 5)) === 1));
        const pool = near.length ? near : free;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        cells[pick] = t;
        fresh.push(pick);
      }
    });
    const score = TEAMS.map((t, i) => cells.filter(c => c === i).length);
    const list = TEAMS.map((t, i) => `<p style="color:${t.color}"><b>${t.name} : ${score[i]} cases</b></p>`).join('');
    const grid = cells.map((c, i) => `<i class="${fresh.includes(i) ? 'new' : ''}" style="background:${c === null ? '#fff2' : TEAMS[c].color}"></i>`).join('');
    screen(`<h2>Bataille d’équipes</h2><div class="kk-board">${grid}</div><div class="kk-teams">${list}</div>`, done);
  }
  function boss(players, done) {
    const before = hp;
    const hits = players.filter(p => p.lastCorrect).length;
    hp = Math.max(0, hp - hits);
    const el = screen(`<h2>${hp ? 'Le golem tient encore' : 'Victoire ! Le golem est vaincu'}</h2>
      <svg class="kk-boss${hits ? ' hit' : ''}${hp ? '' : ' dead'}" viewBox="0 0 200 180" aria-hidden="true">
      <path d="M50 60L70 20H130L150 60L190 75L180 140L155 130L145 175H115L100 145L85 175H55L45 130L20 140L10 75Z" fill="#6b7280" stroke="#1f2937" stroke-width="5"/>
      <path d="M72 55L95 65M128 55L105 65" stroke="#1f2937" stroke-width="7"/><circle cx="82" cy="72" r="8" fill="#facc15"/><circle cx="118" cy="72" r="8" fill="#facc15"/>
      <path d="M75 105L85 95L95 105L105 95L115 105L125 95" stroke="#1f2937" stroke-width="5" fill="none"/></svg>
      <div class="kk-hp"><span style="width:${before / maxHp * 100}%"></span></div><p><b>${hp} / ${maxHp}</b> points de vie (dégâts : ${before - hp})</p>`, done);
    setTimeout(() => { el.querySelector('.kk-hp span').style.width = hp / maxHp * 100 + '%'; }, 400);
  }

  // ---- Saisie des mots mystère ----
  function addMysteries() {
    const input = $('mystery-input');
    let added = 0;
    const rest = [];
    input.value.split('\n').filter(l => l.trim()).forEach(line => {
      const [word, ...clues] = line.split('|').map(s => s.replace(/[<>]/g, '').trim()).filter(Boolean);
      if (!word || clues.length < 2) { rest.push(line); return; }
      App.state.questions.push({ id: Date.now() + Math.random(), type: 'open', text: `🔍 Mot mystère (${word.length} caractères)`, answer: word, clues: clues.slice(0, 4) });
      added++;
    });
    input.value = rest.join('\n');
    Admin.renderQuestions();
    App.showToast(`${added} mot(s) mystère ajouté(s)` + (rest.length ? ' ; les lignes restantes sont incomplètes' : ''), added ? 'success' : 'error');
  }
  return { start, between, startClues, stopClues, showClues, revealed, cluePoints, addMysteries };
})();
