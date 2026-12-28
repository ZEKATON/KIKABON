// Panneau professeur de l'atelier
const Atelier = (() => {
  let room = null, box, timer, lastKey = '';
  try { room = JSON.parse(sessionStorage.getItem('kk_room')); } catch (e) {}
  function el(tag, text, parent) { const e = document.createElement(tag); e.textContent = text || ''; parent.appendChild(e); return e; }
  function button(text, parent, fn) { const b = el('button', text, parent); b.className = 'btn btn-primary sm'; b.onclick = fn; return b; }
  async function call(action, data) {
    const r = await fetch('/api/atelier/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...room, ...data }) });
    return r.ok ? r.json() : null;
  }
  async function create() {
    room = await (await fetch('/api/atelier/create', { method: 'POST' })).json();
    try { sessionStorage.setItem('kk_room', JSON.stringify(room)); } catch (e) {}
  }
  async function open() {
    if (!room || !(await call('state'))) await create();
    box = document.createElement('div');
    box.className = 'kk-overlay kk-atelier';
    document.body.appendChild(box);
    el('h2', 'Atelier, code ' + room.code, box);
    const url = location.origin + '/atelier.html?code=' + room.code;
    const qr = el('div', '', box); qr.className = 'kk-qr';
    if (window.QRCode) new QRCode(qr, { text: url, width: 180, height: 180 });
    el('a', url, box).href = url;
    const prompt = el('textarea', '', box);
    prompt.placeholder = 'Consigne à débattre, par exemple : Définissez le besoin en fonds de roulement.';
    const bar = el('div', '', box); bar.className = 'kk-bar';
    button('1. Lancer la rédaction', bar, () => { if (prompt.value.trim()) phase('write', prompt.value); else prompt.focus(); });
    button('2. Ouvrir le vote', bar, () => phase('vote'));
    button('3. Montrer les résultats', bar, () => phase('results'));
    button('✏️ Les élèves créent des questions', bar, () => phase('create'));
    button('Fermer', bar, () => { clearInterval(timer); box.remove(); });
    el('div', '', box).className = 'kk-list';
    lastKey = '';
    refresh();
    timer = setInterval(refresh, 2000);
  }
  async function phase(name, prompt) { await call('phase', { phase: name, prompt }); refresh(); }
  async function refresh() {
    const d = await call('state').catch(() => null);
    if (!d || JSON.stringify(d) === lastKey) return;
    lastKey = JSON.stringify(d);
    const list = box.querySelector('.kk-list');
    list.textContent = '';
    const names = { wait: 'En attente', write: 'Rédaction en cours', vote: 'Vote en cours', results: 'Résultats affichés', create: 'Création de questions' };
    el('h3', names[d.phase] + ' : ' + d.total + ' réponse(s), ' + d.proposals.length + ' question(s) à valider', list);
    d.answers.forEach(a => {
      const c = el('div', '', list); c.className = 'kk-card';
      el('p', a.text, c); el('b', a.name + ' : ' + a.votes + ' vote(s) ', c);
      button('Retirer', c, async () => { await call('remove', { id: a.id }); refresh(); });
    });
    d.proposals.forEach(p => {
      const c = el('div', '', list); c.className = 'kk-card';
      el('p', p.question + ' (proposée par ' + p.name + ')', c);
      p.choices.forEach((x, i) => el('div', (i === p.correct ? '✅ ' : '▫️ ') + x, c));
      button('Valider et ajouter au quiz', c, async () => {
        App.state.questions.push({ id: Date.now() + Math.random(), type: 'qcm', text: p.question, choices: p.choices, correct: p.correct, correctIndices: [p.correct], category: 'Question d’élève' });
        Admin.renderQuestions();
        App.showToast('Ajoutée. Pensez à enregistrer le quiz.', 'success');
        await call('remove', { id: p.id }); refresh();
      });
      button('Refuser', c, async () => { await call('remove', { id: p.id }); refresh(); });
    });
  }
  return { open };
})();
