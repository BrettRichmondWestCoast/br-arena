// The game's server: it hands out the built game as web pages, and runs
// online matches over a WebSocket on the same port.
//
//   npm run build && npm run serve       (then open http://localhost:8080)
//
// There is one room per kind of game. The first person to ask for a kind
// waits in its room; the second starts the match.

import { createReadStream, existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize, resolve } from 'node:path';
import { WebSocketServer } from 'ws';
import { type ClientMsg, NET_PATH, NET_TEAM } from '../src/net/protocol';
import { TICK_DT } from '../src/sim/constants';
import { TEAMS_SCALE, buildTerrain } from '../src/sim/maps/duneSea';
import { type Human, Room } from './room';

const PORT = Number(process.env.PORT) || 8080;
const ROOT = resolve(process.env.GAME_DIR ?? 'dist');

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

const http = createServer((req, res) => {
  const path = decodeURIComponent((req.url ?? '/').split('?')[0]);
  // Is this a server that plays online? The game asks before offering it.
  if (path === '/online') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ online: true, waiting: Object.fromEntries(Object.entries(rooms).map(([k, r]) => [k, r.humans.length])) }));
    return;
  }
  // Only ever a file under the game's own folder.
  let file = normalize(join(ROOT, path));
  if (!file.startsWith(ROOT)) {
    res.writeHead(403).end();
    return;
  }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) {
    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
    return;
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});

console.log('Building the ground…');
const small = buildTerrain(1);
/** One room for each kind of match: the two games with bots, and the solo game with nobody but the players. */
const rooms: Record<string, Room> = {
  deathmatch: new Room('deathmatch', small),
  royale: new Room('royale', small),
  teams: new Room('teams', buildTerrain(TEAMS_SCALE)),
  'deathmatch-alone': new Room('deathmatch', small),
  'royale-alone': new Room('royale', small),
};
rooms['deathmatch-alone'].fill = false;
rooms['royale-alone'].fill = false;
// (In the team game everyone is on one team, against the bots: no more than a team's worth.)
rooms.teams.max = NET_TEAM;

const wss = new WebSocketServer({ server: http, path: NET_PATH, maxPayload: 64 * 1024 });
wss.on('connection', (socket) => {
  let room: Room | null = null;
  let human: Human | null = null;
  socket.on('message', (data) => {
    let msg: ClientMsg;
    try {
      msg = JSON.parse(String(data)) as ClientMsg;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.t === 'join') {
      if (human || typeof msg.mode !== 'string') return;
      // (Without bots there is only the one game: two people on one team have nobody to play.)
      const kind = msg.bots === false ? `${msg.mode}-alone` : msg.mode;
      if (!(kind in rooms)) return;
      if (rooms[kind].full) {
        socket.close(4001, 'That match is full. Try again shortly.');
        return;
      }
      room = rooms[kind];
      human = room.join(
        {
          send: (m) => {
            if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(m));
          },
        },
        msg.hard === true,
      );
    } else if (room && human) {
      room.receive(human, msg);
    }
  });
  socket.on('close', () => {
    if (room && human) room.leave(human);
  });
  socket.on('error', () => socket.close());
});

// A hundred and twenty ticks a second, however unevenly the timer fires.
let last = performance.now();
let owed = 0;
setInterval(() => {
  const now = performance.now();
  owed += (now - last) / 1000;
  last = now;
  // (After a long stall, carry on from here rather than race to catch up.)
  if (owed > 0.25) owed = 0.25;
  while (owed >= TICK_DT) {
    owed -= TICK_DT;
    for (const r of Object.values(rooms)) {
      r.beat();
      r.tick();
    }
  }
}, 4);

http.listen(PORT, () => console.log(`The Pit is at http://localhost:${PORT}`));
