/**
 * WebSocket fan-out and reconnect-replay load test using Node 22 built-in global WebSocket.
 * Phase A verifies zero-loss broadcast and arrival spread across N clients; Phase B verifies gap-free replay.
 */
import http from 'node:http';
import https from 'node:https';

const baseUrl = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const clientsCount = Number(process.env.CLIENTS || '50');
const durationSec = Number(process.env.DURATION || '60');
const checkLatency = process.argv.includes('--check-latency');

const parsedBase = new URL(baseUrl);
const wsBase = `${parsedBase.protocol === 'https:' ? 'wss:' : 'ws:'}//${parsedBase.host}`;

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

async function fetchState() {
  const res = await fetch(`${baseUrl}/api/matches/demo/state`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`GET /api/matches/demo/state failed with ${res.status}`);
  }
  return res.json();
}

function checkUpgradeStatus(pathAndQuery) {
  return new Promise((resolve, reject) => {
    const lib = parsedBase.protocol === 'https:' ? https : http;
    const req = lib.request(`${baseUrl}${pathAndQuery}`, {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ=='
      }
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode || 0);
    });
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      resolve(101);
    });
    req.on('error', reject);
    req.end();
  });
}

async function runPhaseA() {
  console.log(`\n=== Phase A: Fan-out (${clientsCount} clients, ${durationSec}s) ===`);
  const initialState = await fetchState();
  const startSince = initialState.latestSeq || 0;

  const clientRecords = Array.from({ length: clientsCount }, () => ({
    caughtUp: false,
    lastSeq: startSince,
    duplicates: 0,
    outOfOrder: 0,
    arrivals: new Map(),
    latencies: []
  }));

  const sockets = [];
  let recording = false;
  let acceptNewSeqs = true;
  let windowMaxSeq = 0;

  await new Promise((resolve, reject) => {
    let caughtUpCount = 0;
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for all ${clientsCount} clients to catch up`));
    }, 20_000);

    for (let i = 0; i < clientsCount; i++) {
      const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=${startSince}`);
      sockets.push(ws);
      const rec = clientRecords[i];

      ws.addEventListener('message', (event) => {
        const msg = JSON.parse(String(event.data));
        if (msg.type === 'caught_up') {
          if (!rec.caughtUp) {
            rec.caughtUp = true;
            caughtUpCount += 1;
            if (caughtUpCount === clientsCount) {
              clearTimeout(timer);
              resolve();
            }
          }
          return;
        }

        if (msg.type === 'ball' && rec.caughtUp && recording) {
          const now = Date.now();
          if (!acceptNewSeqs && msg.seq > windowMaxSeq) {
            return;
          }
          if (acceptNewSeqs && msg.seq > windowMaxSeq) {
            windowMaxSeq = msg.seq;
          }
          if (rec.arrivals.has(msg.seq)) {
            rec.duplicates += 1;
          } else {
            if (msg.seq <= rec.lastSeq) {
              rec.outOfOrder += 1;
            }
            rec.lastSeq = msg.seq;
            rec.arrivals.set(msg.seq, now);
            if (checkLatency && typeof msg.emittedAt === 'number') {
              rec.latencies.push(Math.max(0, now - msg.emittedAt));
            }
          }
        }
      });

      ws.addEventListener('error', () => {
        // Handled cleanly via missing counts if a socket drops.
      });
    }
  });

  recording = true;
  await new Promise((r) => setTimeout(r, durationSec * 1000));
  acceptNewSeqs = false;
  // Allow in-flight boundary messages that already reached some sockets to finish arriving at all sockets.
  await new Promise((r) => setTimeout(r, 1500));

  for (const ws of sockets) {
    try {
      ws.close();
    } catch {
      // Ignore.
    }
  }

  const allSeqsSet = new Set();
  for (const rec of clientRecords) {
    for (const seq of rec.arrivals.keys()) {
      allSeqsSet.add(seq);
    }
  }
  const allSeqs = Array.from(allSeqsSet).sort((a, b) => a - b);

  let missing = 0;
  let duplicates = 0;
  let outOfOrder = 0;
  const spreads = [];
  const allLatencies = [];

  for (const rec of clientRecords) {
    duplicates += rec.duplicates;
    outOfOrder += rec.outOfOrder;
    for (const l of rec.latencies) {
      allLatencies.push(l);
    }
  }

  for (const seq of allSeqs) {
    const times = [];
    for (const rec of clientRecords) {
      const t = rec.arrivals.get(seq);
      if (t === undefined) {
        missing += 1;
      } else {
        times.push(t);
      }
    }
    if (times.length === clientsCount) {
      spreads.push(Math.max(...times) - Math.min(...times));
    }
  }

  spreads.sort((a, b) => a - b);
  allLatencies.sort((a, b) => a - b);

  const spreadP50 = percentile(spreads, 50);
  const spreadP95 = percentile(spreads, 95);
  const spreadMax = spreads.length > 0 ? spreads[spreads.length - 1] : 0;
  const latencyP50 = percentile(allLatencies, 50);
  const latencyP95 = percentile(allLatencies, 95);
  const latencyMax = allLatencies.length > 0 ? allLatencies[allLatencies.length - 1] : 0;

  const passed =
    allSeqs.length > 0 &&
    missing === 0 &&
    duplicates === 0 &&
    outOfOrder === 0 &&
    spreadMax < 1000 &&
    (!checkLatency || latencyP95 < 1000);

  console.table([
    {
      clients: clientsCount,
      ballsObserved: allSeqs.length,
      missing,
      duplicates,
      outOfOrder,
      spreadP50Ms: spreadP50,
      spreadP95Ms: spreadP95,
      spreadMaxMs: spreadMax,
      ...(checkLatency
        ? { latencyP50Ms: latencyP50, latencyP95Ms: latencyP95, latencyMaxMs: latencyMax }
        : {}),
      result: passed ? 'PASS' : 'FAIL'
    }
  ]);

  return passed;
}

function collectWsBalls(url, targetLiveBallsAfterCaughtUp) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const replayed = [];
    const live = [];
    let caughtUpMsg = null;
    let helloMsg = null;
    let gapMsg = null;
    let resetMsg = null;

    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // Ignore.
      }
      reject(new Error(`Timed out collecting balls from ${url}`));
    }, 30_000);

    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === 'hello') helloMsg = msg;
      else if (msg.type === 'gap') gapMsg = msg;
      else if (msg.type === 'reset') resetMsg = msg;
      else if (msg.type === 'caught_up') caughtUpMsg = msg;
      else if (msg.type === 'ball') {
        if (!caughtUpMsg) replayed.push(msg.seq);
        else live.push(msg.seq);

        if (caughtUpMsg && live.length >= targetLiveBallsAfterCaughtUp) {
          clearTimeout(timer);
          ws.close();
          resolve({ helloMsg, gapMsg, resetMsg, caughtUpMsg, replayed, live });
        }
      }
    });

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

async function runPhaseB() {
  console.log('\n=== Phase B: Reconnect Replay ===');
  const results = [];
  let allPassed = true;

  for (let round = 1; round <= 3; round++) {
    const snap = await fetchState();
    const initial = await collectWsBalls(`${wsBase}/ws?matchId=demo&since=${snap.latestSeq}`, 3);
    const lastSeqL = initial.live[initial.live.length - 1];

    // Wait 12 seconds so >= 4 balls are simulated while disconnected.
    await new Promise((r) => setTimeout(r, 12_000));

    const reconnect = await collectWsBalls(`${wsBase}/ws?matchId=demo&since=${lastSeqL}`, 2);
    const combined = [...reconnect.replayed, ...reconnect.live];

    let contiguous = combined.length >= 5 && combined[0] === lastSeqL + 1;
    for (let i = 1; i < combined.length; i++) {
      if (combined[i] !== combined[i - 1] + 1) {
        contiguous = false;
      }
    }
    const ok = Boolean(reconnect.caughtUpMsg) && !reconnect.gapMsg && !reconnect.resetMsg && contiguous;
    if (!ok) allPassed = false;

    results.push({
      check: `reconnect-round-${round}`,
      since: lastSeqL,
      replayedCount: reconnect.replayed.length,
      liveCount: reconnect.live.length,
      firstSeq: combined[0],
      lastSeq: combined[combined.length - 1],
      result: ok ? 'PASS' : 'FAIL'
    });
  }

  // since=0 replay check
  const fromZero = await collectWsBalls(`${wsBase}/ws?matchId=demo&since=0`, 1);
  const zeroCombined = [...fromZero.replayed, ...fromZero.live];
  let zeroContiguous = zeroCombined.length >= 2;
  for (let i = 1; i < zeroCombined.length; i++) {
    if (zeroCombined[i] !== zeroCombined[i - 1] + 1) zeroContiguous = false;
  }
  const endsAtCaughtUp =
    fromZero.replayed.length === 0 ||
    fromZero.replayed[fromZero.replayed.length - 1] <= fromZero.caughtUpMsg.latestSeq;
  const zeroOk = Boolean(fromZero.caughtUpMsg) && zeroContiguous && endsAtCaughtUp;
  if (!zeroOk) allPassed = false;
  results.push({
    check: 'since=0',
    since: 0,
    replayedCount: fromZero.replayed.length,
    liveCount: fromZero.live.length,
    firstSeq: zeroCombined[0],
    lastSeq: zeroCombined[zeroCombined.length - 1],
    result: zeroOk ? 'PASS' : 'FAIL'
  });

  // since=abc -> HTTP 400
  const status400 = await checkUpgradeStatus('/ws?matchId=demo&since=abc');
  const badOk = status400 === 400;
  if (!badOk) allPassed = false;
  results.push({
    check: 'since=abc',
    since: 'abc',
    replayedCount: 0,
    liveCount: 0,
    firstSeq: status400,
    lastSeq: status400,
    result: badOk ? 'PASS' : 'FAIL'
  });

  console.table(results);
  return allPassed;
}

async function main() {
  const phaseAOk = await runPhaseA();
  const phaseBOk = await runPhaseB();
  const overall = phaseAOk && phaseBOk;
  console.log(`\nLoadtest overall: ${overall ? 'PASS' : 'FAIL'}`);
  process.exit(overall ? 0 : 1);
}

main().catch((err) => {
  console.error('Loadtest failed with error:', err);
  process.exit(1);
});
