// Atelier : réponses soumises au vote et questions créées par les élèves (en mémoire)
const crypto = require('crypto');
const rooms = new Map();
const clean = (v, n) => String(v || '').replace(/[<>]/g, '').trim().slice(0, n);

async function handle(req, res, url, readBody, json) {
  const [, , , action] = url.pathname.split('/');
  const body = req.method === 'POST' ? await readBody(req) : Object.fromEntries(url.searchParams);
  if (action === 'create') {
    for (const [c, r] of rooms) if (Date.now() - r.at > 12 * 3600000) rooms.delete(c);
    let code;
    do { code = String(crypto.randomInt(1000, 10000)); } while (rooms.has(code));
    const room = { token: crypto.randomBytes(16).toString('hex'), at: Date.now(), phase: 'wait', prompt: '', answers: [], votes: new Map(), proposals: [], n: 0 };
    rooms.set(code, room);
    return json(200, { code, token: room.token });
  }
  const room = rooms.get(String(body.code));
  if (!room) return json(404, { error: 'Atelier introuvable' });
  const teacher = body.token === room.token;
  const user = clean(body.user, 40);

  if (action === 'phase' && teacher) {
    if (!['wait', 'write', 'vote', 'results', 'create'].includes(body.phase)) return json(400, { error: 'Phase inconnue' });
    if (body.phase === 'write') { room.prompt = clean(body.prompt, 300); room.answers = []; room.votes = new Map(); }
    room.phase = body.phase;
  } else if (action === 'answer' && room.phase === 'write' && user) {
    const text = clean(body.text, 400);
    if (!text) return json(400, { error: 'Réponse vide' });
    const mine = room.answers.find(a => a.user === user);
    if (mine) mine.text = text;
    else if (room.answers.length < 200) room.answers.push({ id: ++room.n, user, name: clean(body.name, 20), text });
  } else if (action === 'vote' && room.phase === 'vote' && user) {
    const target = room.answers.find(a => a.id === Number(body.id));
    if (!target || target.user === user) return json(400, { error: 'Vote impossible' });
    const mine = room.votes.get(user) || new Set();
    if (mine.has(target.id)) mine.delete(target.id);
    else if (mine.size < 2) mine.add(target.id);
    room.votes.set(user, mine);
  } else if (action === 'propose' && room.phase === 'create' && user) {
    const question = clean(body.question, 300);
    const choices = (Array.isArray(body.choices) ? body.choices : []).slice(0, 4).map(c => clean(c, 120));
    const correct = Number(body.correct);
    if (!question || choices.length < 2 || choices.some(c => !c) || !choices[correct]) return json(400, { error: 'Question incomplète' });
    if (room.proposals.filter(p => p.user === user).length >= 3) return json(400, { error: '3 questions maximum' });
    if (room.proposals.length < 200) room.proposals.push({ id: ++room.n, user, name: clean(body.name, 20), question, choices, correct });
  } else if (action === 'remove' && teacher) {
    room.proposals = room.proposals.filter(p => p.id !== Number(body.id));
    room.answers = room.answers.filter(a => a.id !== Number(body.id));
  } else if (action !== 'state') {
    return json(409, { error: 'Action impossible pour le moment' });
  }

  const count = id => [...room.votes.values()].filter(s => s.has(id)).length;
  let answers = [];
  if (teacher || room.phase === 'vote' || room.phase === 'results') {
    answers = room.answers.map(a => ({
      id: a.id, text: a.text, mine: a.user === user,
      voted: !!room.votes.get(user)?.has(a.id),
      name: teacher || room.phase === 'results' ? a.name : '',
      votes: teacher || room.phase === 'results' ? count(a.id) : 0,
    }));
    if (room.phase === 'results') answers.sort((a, b) => b.votes - a.votes);
  }
  return json(200, {
    phase: room.phase, prompt: room.prompt, answers, total: room.answers.length,
    proposals: teacher ? room.proposals.map(({ user, ...p }) => p) : [],
  });
}
module.exports = { handle };
