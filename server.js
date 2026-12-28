// ============================================================
//  SERVER.JS — Serveur Node.js avec API REST + SSE
//  Permet la communication cross-device (prof + téléphones élèves)
// ============================================================
const http = require('http');
const fs   = require('fs');
const path = require('path');
const auth = require('./auth');

const requestedPort = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, 'public');

function startServer(port) {
  const server = http.createServer(async (req, res) => {
    const url      = new URL(req.url, `http://${req.headers.host}`);
    const pathname = url.pathname;
    const method   = req.method;

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    if (method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };

    if (pathname.startsWith('/api/auth/')) return auth.handle(req, res, pathname, readBody, json);

    // ── POST /api/host ─────────────────────────────────────────
    // L'admin crée une nouvelle session de jeu
    if (pathname === '/api/host' && method === 'POST') {
      if (!auth.isAdmin(req)) return json(401, { error: 'Connexion professeur requise' });
      const body = await readBody(req);
      if (!Array.isArray(body.questions) || body.questions.length === 0) {
        return json(400, { error: 'questions required' });
      }
      const requestedCode = normalizeRequestedCode(body.code);
      const code = requestedCode || uniqueCode();
      const adminToken = Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
      const previousGame = games.get(code);
      if (previousGame) {
        forceResetGameSession(code, { reason: 'new_session', redirectCode: code });
        previousGame.sseClients.forEach(r => { try { r.end(); } catch {} });
        games.delete(code);
      }
      games.set(code, {
        code, adminToken,
        questions:       body.questions,
        players:         [],
        sseClients:      new Set(),
        createdAt:       Date.now(),
        gamePhase:       'lobby',
        currentQuestion: null,
        currentQuestionIndex: 0,
        resetTimer:      null,
      });
      clearStaleGamesForNewHostSession(code);
      return json(200, { code, adminToken });
    }

    // ── GET /api/ping ─────────────────────────────────────────
    // Heartbeat pour limiter les effets du sommeil Render côté clients
    if (pathname === '/api/ping' && method === 'GET') {
      const active = getLatestActiveGame();
      return json(200, {
        ok: true,
        now: Date.now(),
        activeCode: active ? active.code : null,
      });
    }

    // ── GET /api/game/:code ────────────────────────────────────
    // Le joueur vérifie si la partie existe avant de rejoindre
    if (pathname === '/api/game-active' && method === 'GET') {
      const game = getLatestActiveGame();
      if (!game) return json(404, { error: 'Aucune partie active' });
      return json(200, { code: game.code, playerCount: game.players.length, players: game.players, gamePhase: game.gamePhase });
    }

    if (pathname.startsWith('/api/game/') && method === 'GET') {
      const code = pathname.split('/')[3];
      const game = games.get(code);
      if (!game) return json(404, { error: 'Partie introuvable' });
      if (game.gamePhase !== 'ended') {
        const active = getLatestActiveGame();
        if (active && active.code !== code) {
          return json(409, {
            error: 'Partie inactive',
            redirectCode: active.code,
            redirectPath: '/join-new-game?code=' + active.code,
          });
        }
      }
      return json(200, {
        code,
        playerCount: game.players.length,
        players: game.players,
        gamePhase: game.gamePhase,
      });
    }

    // ── POST /api/join/:code ───────────────────────────────────
    // Un joueur rejoint la partie
    if (pathname.startsWith('/api/join/') && method === 'POST') {
      const code = pathname.split('/')[3];
      const game = games.get(code);
      if (!game) return json(404, { error: 'Partie introuvable' });

      if (game.gamePhase !== 'ended') {
        const active = getLatestActiveGame();
        if (active && active.code !== code) {
          return json(409, {
            error: 'Partie inactive',
            redirectCode: active.code,
            redirectPath: '/join-new-game?code=' + active.code,
          });
        }
      }

      if (game.gamePhase === 'ended') {
        const active = getLatestActiveGame(code);
        const redirectCode = active ? active.code : null;
        return json(410, {
          error: 'Session close',
          event: 'game_already_ended',
          redirectCode,
          redirectPath: redirectCode ? ('/join-new-game?code=' + redirectCode) : '/join-new-game',
        });
      }

      const body = await readBody(req);
      body.avatar = String(body.avatar || '').replace(/[<>"'&`]/g, '').slice(0, 8);
      body.color = /^#[0-9a-fA-F]{6}$/.test(body.color) ? body.color : '';
      const requestedPlayerId = Number(body.playerId);
      const requestedName = String(body.name || '').replace(/[<>"'&`]/g, '').slice(0, 30);
      const requestedSessionId = String(body.sessionId || '').slice(0, 80);
      const normalizedRequestedName = normalizePlayerName(requestedName);
      const currentQuestionPayload = game.currentQuestion
        ? {
            question: game.currentQuestion.question,
            idx: game.currentQuestion.idx,
            total: game.currentQuestion.total,
            timeLeft: Math.max(0, game.currentQuestion.duration - Math.floor((Date.now() - game.currentQuestion.startedAt) / 1000)),
          }
        : null;
      if (Number.isFinite(requestedPlayerId)) {
        const existing = game.players.find(p => p.id === requestedPlayerId);
        if (existing) {
          if (requestedSessionId) existing.sessionId = requestedSessionId;
          return json(200, {
            player: existing,
            rejoined: true,
            score: Number.isFinite(Number(existing.score)) ? Number(existing.score) : 0,
            currentQuestionIndex: Number.isInteger(game.currentQuestionIndex) ? game.currentQuestionIndex : 0,
            gamePhase: game.gamePhase,
            currentQuestion: currentQuestionPayload,
          });
        }
      }

      // Reconnexion prioritaire par sessionId client (plus robuste qu'un simple pseudo)
      if (requestedSessionId) {
        const sameSessionPlayer = game.players.find(p => String(p.sessionId || '') === requestedSessionId);
        if (sameSessionPlayer) {
          if (body.avatar) sameSessionPlayer.avatar = body.avatar;
          if (body.color) sameSessionPlayer.color = body.color;
          return json(200, {
            player: sameSessionPlayer,
            rejoined: true,
            score: Number.isFinite(Number(sameSessionPlayer.score)) ? Number(sameSessionPlayer.score) : 0,
            currentQuestionIndex: Number.isInteger(game.currentQuestionIndex) ? game.currentQuestionIndex : 0,
            gamePhase: game.gamePhase,
            currentQuestion: currentQuestionPayload,
          });
        }
      }

      // Reconnexion de secours: meme nom => recuperer le profil (score/position) existant.
      if (normalizedRequestedName) {
        const sameNamePlayer = game.players.find(p => normalizePlayerName(p.name) === normalizedRequestedName);
        if (sameNamePlayer) {
          if (requestedSessionId) sameNamePlayer.sessionId = requestedSessionId;
          if (body.avatar) sameNamePlayer.avatar = body.avatar;
          if (body.color) sameNamePlayer.color = body.color;
          return json(200, {
            player: sameNamePlayer,
            rejoined: true,
            score: Number.isFinite(Number(sameNamePlayer.score)) ? Number(sameNamePlayer.score) : 0,
            currentQuestionIndex: Number.isInteger(game.currentQuestionIndex) ? game.currentQuestionIndex : 0,
            gamePhase: game.gamePhase,
            currentQuestion: currentQuestionPayload,
          });
        }
      }

      if (!requestedName) return json(400, { error: 'name required' });
      const player = {
        id:     Date.now() + Math.random(),
        name:   requestedName,
        avatar: body.avatar || '🐼',
        color:  body.color  || '#4fa3ff',
        sessionId: requestedSessionId || null,
        score:  0,
        position: 0,
        answeredCurrentQuestion: false,
      };
      game.players.push(player);
      broadcast(code, 'playerJoin', player);
      return json(200, {
        player,
        rejoined: false,
        score: 0,
        currentQuestionIndex: Number.isInteger(game.currentQuestionIndex) ? game.currentQuestionIndex : 0,
        gamePhase: game.gamePhase,
        currentQuestion: currentQuestionPayload,
      });
    }

    // ── GET /api/events/:code ──────────────────────────────────
    // Flux SSE — l'admin ET les joueurs s'y connectent
    if (pathname.startsWith('/api/events/') && method === 'GET') {
      const code = pathname.split('/')[3];
      const game = games.get(code);
      if (!game) { res.writeHead(404); res.end('Game not found'); return; }
      if (game.gamePhase !== 'ended') {
        const active = getLatestActiveGame();
        if (active && active.code !== code) {
          return json(409, {
            error: 'Partie inactive',
            redirectCode: active.code,
            redirectPath: '/join-new-game?code=' + active.code,
          });
        }
      }

      res.writeHead(200, {
        'Content-Type':      'text/event-stream',
        'Cache-Control':     'no-cache',
        'Connection':        'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.write(': stream open\n\n');
      const initPayload = { players: game.players, gamePhase: game.gamePhase };
      if (game.currentQuestion) {
        const elapsed = Math.floor((Date.now() - game.currentQuestion.startedAt) / 1000);
        const remaining = Math.max(0, game.currentQuestion.duration - elapsed);
        const filteredQuestion = { ...game.currentQuestion.question };
        delete filteredQuestion.correct;
        delete filteredQuestion.correctIndices;
        delete filteredQuestion.answer;
        initPayload.currentQuestion = {
          question: filteredQuestion,
          idx:      game.currentQuestion.idx,
          total:    game.currentQuestion.total,
          timeLeft: remaining,
        };
      }
      res.write(`event: init\ndata: ${JSON.stringify(initPayload)}\n\n`);

      game.sseClients.add(res);

      const ping = setInterval(() => {
        try { res.write(': ping\n\n'); }
        catch { clearInterval(ping); game.sseClients.delete(res); }
      }, 20000);

      req.on('close', () => {
        clearInterval(ping);
        game.sseClients.delete(res);
      });
      return;
    }

    // ── POST /api/answer/:code ─────────────────────────────────
    // Un joueur soumet sa réponse
    if (pathname.startsWith('/api/answer/') && method === 'POST') {
      const code = pathname.split('/')[3];
      const game = games.get(code);
      if (!game) return json(404, { error: 'Partie introuvable' });
      if (game.gamePhase !== 'game' || !game.currentQuestion) {
        return json(409, { error: 'Question inactive' });
      }
      const body = await readBody(req);
      const { playerId, answerIndices, answerIndex, answer } = body;
      const player = game.players.find(p => p.id === playerId);
      if (player && !player.answeredCurrentQuestion) {
        const normalizedIndices = Array.isArray(answerIndices)
          ? [...new Set(answerIndices.filter(i => Number.isInteger(i) && i >= 0))].sort((a, b) => a - b)
          : (typeof answerIndex === 'number' ? [answerIndex] : []);
        player.answeredCurrentQuestion = true;
        player.lastAnswerIndices = normalizedIndices;
        player.lastAnswerIndex = normalizedIndices.length > 0 ? normalizedIndices[0] : null;
        player.lastAnswer = typeof answer === 'string' ? answer.slice(0, 200) : null;
        broadcast(code, 'playerAnswer', {
          playerId,
          answerIndices: normalizedIndices,
          answerIndex: normalizedIndices.length > 0 ? normalizedIndices[0] : null,
          answer,
        });
      }
      return json(200, { ok: true });
    }

    // ── POST /api/admin/:code/broadcast ───────────────────────
    // L'admin diffuse un événement à tous les clients SSE
    if (pathname.startsWith('/api/admin/') && pathname.endsWith('/broadcast') && method === 'POST') {
      const code = pathname.split('/')[3];
      const game = games.get(code);
      if (!game) return json(404, { error: 'Partie introuvable' });
      const body = await readBody(req);
      if (body.adminToken !== game.adminToken) return json(403, { error: 'Unauthorized' });

      if (body.type === 'question') {
        game.players.forEach(p => {
          p.answeredCurrentQuestion = false;
          p.lastAnswerIndices = undefined;
          p.lastAnswerIndex = undefined;
          p.lastAnswer = undefined;
        });
      }
      if (body.type === 'gameEnd' && Array.isArray(body.payload?.players)) {
        body.payload.players.forEach(upd => {
          const p = game.players.find(p => p.id === upd.id);
          if (p) {
            p.score = Number.isFinite(Number(upd.score)) ? Number(upd.score) : 0;
            p.position = Number.isFinite(Number(upd.position)) ? Number(upd.position) : 0;
          }
        });
      }

      if (body.type === 'gameStart') {
        if (game.resetTimer) {
          clearTimeout(game.resetTimer);
          game.resetTimer = null;
        }
        game.gamePhase = 'game';
      } else if (body.type === 'question') {
        game.currentQuestion = {
          question:  body.payload.question,
          idx:       body.payload.idx,
          total:     body.payload.total,
          duration:  body.payload.timeLeft,
          startedAt: Date.now(),
        };
        game.currentQuestionIndex = Number.isInteger(body.payload.idx) ? body.payload.idx : game.currentQuestionIndex;
        game.gamePhase = 'game';
      } else if (body.type === 'update_state') {
        if (!body.payload || typeof body.payload !== 'object') body.payload = {};
        if (!Number.isInteger(body.payload.currentQuestionIndex)) {
          body.payload.currentQuestionIndex = game.currentQuestionIndex;
        }
        if (body.payload.phase === 'question' && !body.payload.question && game.currentQuestion) {
          body.payload.question = game.currentQuestion.question;
          body.payload.total = game.currentQuestion.total;
          const elapsed = Math.floor((Date.now() - game.currentQuestion.startedAt) / 1000);
          body.payload.timeLeft = Math.max(0, game.currentQuestion.duration - elapsed);
        }
        game.gamePhase = body.payload.phase === 'question' ? 'game' : game.gamePhase;
      } else if (body.type === 'next_question') {
        const payload = body.payload || {};
        const nextIndex = Number.isInteger(payload.currentQuestionIndex)
          ? payload.currentQuestionIndex
          : (Number.isInteger(payload.idx) ? payload.idx : null);
        if (nextIndex !== null) {
          game.currentQuestionIndex = nextIndex;
        }
        game.gamePhase = 'game';
      } else if (body.type === 'questionEnd') {
        game.currentQuestion = null;
      } else if (body.type === 'gameEnd') {
        game.gamePhase = 'ended';
        game.currentQuestion = null;
        game.resetTimer = setTimeout(() => {
          forceResetGameSession(code, { reason: 'ended' });
        }, 1500);
      }

      let payloadToBroadcast = body.payload || {};
      if ((body.type === 'question' || body.type === 'update_state') && payloadToBroadcast.question) {
        const filteredQuestion = { ...payloadToBroadcast.question };
        delete filteredQuestion.correct;
        delete filteredQuestion.correctIndices;
        delete filteredQuestion.answer;
        payloadToBroadcast = {
          ...payloadToBroadcast,
          question: filteredQuestion,
        };
      }

      broadcast(code, body.type, payloadToBroadcast);
      return json(200, { ok: true });
    }

    if (pathname === '/admin' || pathname === '/admin/') {
      return serveStatic('/index.html', res);
    }
    if (pathname === '/play' || pathname === '/play/') {
      return serveStatic('/player.html', res);
    }
    if (pathname === '/join-new-game' || pathname === '/join-new-game/') {
      return serveStatic('/player.html', res);
    }

    serveStatic(pathname, res);
  });

  server.on('error', (error) => {
    if (error && error.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Stop the previous Kikabon process, then restart on http://localhost:${port}.`);
      process.exit(1);
    }
    console.error('Server startup error:', error);
    process.exitCode = 1;
  });

  server.listen(port, () => {
    console.log(`Kikabon running at http://localhost:${port}`);
  });
}

const port = requestedPort;
startServer(port);

// ---- Util: lire le body JSON ----
function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); }
    });
  });
}

// ---- État en mémoire ----
// Map<code, { code, adminToken, questions, players, sseClients, createdAt }>
const games = new Map();

// Nettoyage automatique des parties > 4h
setInterval(() => {
  const cutoff = Date.now() - 4 * 60 * 60 * 1000;
  for (const [code, game] of games) {
    if (game.createdAt < cutoff) {
      console.log('Nettoyage de la partie inaktive:', code);
      games.delete(code);
    }
  }
}, 60 * 60 * 1000);

// ---- Fonctions utilitaires ----
function serveStatic(pathname, res) {
  const filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  const extname = path.extname(filePath).slice(1);
  const mimeTypes = {
    html: 'text/html',
    js:   'application/javascript',
    css:  'text/css',
    png:  'image/png',
    jpg:  'image/jpeg',
    gif:  'image/gif',
    svg:  'image/svg+xml',
    ico:  'image/x-icon',
  };
  const contentType = mimeTypes[extname] || 'application/octet-stream';
  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404);
      res.end('404 Not Found');
      return;
    }
    const cacheControl = ['html', 'css', 'js'].includes(extname)
      ? 'no-cache, no-store, must-revalidate'
      : 'public, max-age=86400';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Cache-Control': cacheControl,
    });
    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
  });
}

function normalizePlayerName(name) {
  return String(name || '').trim().toLowerCase().replace(/[^\w\s]/g, '');
}

function normalizeRequestedCode(code) {
  return String(code || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function uniqueCode() {
  let code;
  do {
    code = Math.random().toString(36).slice(2, 8).toUpperCase();
  } while (games.has(code));
  return code;
}

function getLatestActiveGame(exceptCode) {
  let latestGame = null;
  for (const game of games.values()) {
    if (game.gamePhase !== 'ended' && game.code !== exceptCode) {
      if (!latestGame || game.createdAt > latestGame.createdAt) {
        latestGame = game;
      }
    }
  }
  return latestGame;
}

function broadcast(code, type, payload) {
  const game = games.get(code);
  if (!game) return;
  const json = JSON.stringify(payload || {});
  game.sseClients.forEach(client => {
    try {
      client.write(`event: ${type}\ndata: ${json}\n\n`);
    } catch (e) {
      console.error('Error broadcasting to client:', e);
    }
  });
}

function forceResetGameSession(code, options) {
  const game = games.get(code);
  if (!game) return;
  game.sseClients.forEach(client => { try { client.end(); } catch {} });
  games.delete(code);
  if (options?.reason === 'ended') {
    console.log('Session close:', code);
  } else {
    console.log('Session reset:', code, options?.reason);
  }
}

function clearStaleGamesForNewHostSession(activeCode) {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000;
  for (const [code, game] of games) {
    if (game.createdAt < cutoff && code !== activeCode) {
      console.log('Nettoyage de la partie ancienne:', code);
      games.delete(code);
    }
  }
}

