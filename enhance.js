// Salle d'attente, compte à rebours, course animée, turbo, fanfare
const Enhance = (() => {
  const $ = id => document.getElementById(id);
  const esc = v => String(v).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  function car(color) {
    return `<svg class="kart" viewBox="0 0 64 32" aria-hidden="true"><path d="M3 22L6 14H18L26 6H40L46 14L60 17V24H3Z" fill="${esc(color)}" stroke="#101828" stroke-width="2"/><path d="M27 9H38L42 14H22Z" fill="#cfe9ff"/><circle cx="17" cy="24" r="7" fill="#101828"/><circle cx="48" cy="24" r="7" fill="#101828"/><circle cx="17" cy="24" r="2.5" fill="#cbd5e1"/><circle cx="48" cy="24" r="2.5" fill="#cbd5e1"/></svg>`;
  }
  function overlay(cls, html) {
    const el = document.createElement('div');
    el.className = 'kk-overlay ' + cls;
    el.innerHTML = html;
    document.body.appendChild(el);
    return el;
  }
  let audio;
  function beep(freq, duration = 0.12, delay = 0) {
    if ($('setting-sound') && !$('setting-sound').checked) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      audio.resume();
      const o = audio.createOscillator(), g = audio.createGain(), t = audio.currentTime + delay;
      o.type = 'square'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + duration);
      o.connect(g); g.connect(audio.destination); o.start(t); o.stop(t + duration);
    } catch (e) {}
  }
  // 10 dernières secondes (plus aigu à partir de 3), puis gong de fin
  function tick(left) {
    if (left > 10) return;
    if (left > 0) beep(left <= 3 ? 1320 : 880);
    else beep(220, 0.8);
  }
  function countdown(done) {
    const el = overlay('kk-count', '<b></b>');
    let n = 3;
    (function tick() {
      if (!n) { el.remove(); if (done) { beep(1047, 0.35); done(); } return; }
      if (done) beep(523, 0.18);
      el.firstChild.outerHTML = `<b>${n--}</b>`;
      setTimeout(tick, 800);
    })();
  }
  // Classement : les voitures partent de l'ancien ordre puis se dépassent
  function showRace(players, total, done) {
    [392, 523, 659].forEach((f, i) => beep(f, 0.15, i * 0.13));
    const before = [...players].sort((a, b) => (b.prevScore || 0) - (a.prevScore || 0));
    const after = [...players].sort((a, b) => b.score - a.score || b.position - a.position);
    const el = overlay('kk-race', '<h2>Classement</h2><div class="kk-lanes"></div><button class="btn btn-primary lg">Continuer</button>');
    const lanes = el.querySelector('.kk-lanes');
    lanes.style.height = players.length * 52 + 'px';
    const rows = before.map((p, i) => {
      const row = document.createElement('div');
      row.className = 'kk-lane';
      row.style.top = i * 52 + 'px';
      row.innerHTML = `<span class="kk-name">${esc(p.avatar)} ${esc(p.name)}${p.streak >= 3 ? ' 🔥' : ''}</span><span class="kk-road"><span class="kk-car" style="left:${(p.prevPosition || 0) / total * 100}%">${car(p.color)}</span></span><span class="kk-pts">${p.score} pts</span>`;
      lanes.appendChild(row);
      return { p, row };
    });
    setTimeout(() => rows.forEach(({ p, row }) => {
      row.querySelector('.kk-car').style.left = p.position / total * 100 + '%';
    }), 500);
    setTimeout(() => rows.forEach(({ p, row }) => { row.style.top = after.indexOf(p) * 52 + 'px'; }), 1700);
    el.querySelector('button').onclick = () => { el.remove(); done(); };
  }
  // Retourne les points gagnés et le multiplicateur d'avance
  function bonus(player, correct, seconds, duration) {
    player.streak = correct ? (player.streak || 0) + 1 : 0;
    if (!correct) return { points: 0, boost: 1 };
    if (!$('setting-turbo')?.checked) return { points: 100, boost: 1 };
    const speed = Math.max(0, 1 - seconds / duration);
    const series = player.streak >= 3;
    return { points: 100 + Math.round(speed * 50) + (series ? 25 : 0), boost: 1 + (speed > 0.66 ? 0.25 : 0) + (series ? 0.25 : 0) };
  }
  function fanfare() {
    if ($('setting-sound') && !$('setting-sound').checked) return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [523, 523, 523, 698, 880, 784, 880, 1047].forEach((f, i) => {
        const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + i * 0.22;
        o.type = 'triangle'; o.frequency.value = f;
        g.gain.setValueAtTime(0.2, t); g.gain.exponentialRampToValueAtTime(0.001, t + (i === 7 ? 1.2 : 0.2));
        o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 1.3);
      });
    } catch (e) {}
  }
  window.addEventListener('DOMContentLoaded', () => {
    const turbo = $('setting-turbo');
    if (!turbo) return; // page élève
    try { turbo.checked = localStorage.getItem('kk_turbo') === '1'; } catch (e) {}
    turbo.onchange = () => { try { localStorage.setItem('kk_turbo', turbo.checked ? '1' : '0'); } catch (e) {} };
    let joined = 0;
    setInterval(() => {
      const count = App.state.players.length;
      if (count > joined && $('screen-lobby')?.classList.contains('active')) beep(1568, 0.1);
      joined = count;
      const code = $('lobby-code'), answers = $('answer-count');
      if (code) code.textContent = App.state.gameCode || '';
      if (answers) answers.textContent = `Réponses reçues : ${App.state.players.filter(p => p.answeredCurrentQuestion).length} / ${App.state.players.length}`;
    }, 300);
  });
  return { car, countdown, tick, showRace, bonus, fanfare };
})();
