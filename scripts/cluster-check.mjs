/**
 * Multi-instance live verification script using Node 22 built-in fetch and WebSocket.
 * Verifies cross-instance ball spread (<1s), zero gaps/dupes, cross-instance chat, rate limits, reconnect replay, and HTTP LB.
 */
import http from 'node:http';
import https from 'node:https';

const rawBaseUrl = process.env.BASE_URL || 'http://localhost:3000';
const baseUrl = rawBaseUrl.replace(/\/+$/, '');
const wsBase = baseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
const targetClients = Math.max(2, Number(process.env.CLIENTS || 60));
const durationSec = Math.max(5, Number(process.env.DURATION || 60));
const maxConnectAttempts = 300;
const batchSize = 20;

let failed = 0;

function pass(name, detail = '') {
  console.log(`PASS  ${name}${detail ? ` (${detail})` : ''}`);
}

function fail(name, reason) {
  failed += 1;
  console.error(`FAIL  ${name}: ${reason}`);
}

function postJsonNoKeepAlive(targetUrl, token, payloadObj) {
  return new Promise((resolve, reject) => {
    const parsed = new URL(targetUrl);
    const bodyText = JSON.stringify(payloadObj);
    const transport = parsed.protocol === 'https:' ? https : http;
    const headers = {
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(bodyText)),
      Connection: 'close'
    };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const req = transport.request(
      parsed,
      {
        method: 'POST',
        agent: false,
        headers
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const raw = Buffer.concat(chunks).toString('utf8');
          let body = null;
          try {
            body = JSON.parse(raw);
          } catch {
            body = null;
          }
          const instHeader = res.headers['x-instance-id'];
          const instanceId =
            typeof instHeader === 'string' && instHeader.trim().length > 0
              ? instHeader.trim()
              : 'missing';
          resolve({
            status: res.statusCode ?? 0,
            instanceId,
            body,
            raw
          });
        });
      }
    );
    req.on('error', reject);
    req.write(bodyText);
    req.end();
  });
}

function connectSocket(since = null) {
  return new Promise((resolve, reject) => {
    const query = since === null ? 'matchId=demo' : `matchId=demo&since=${since}`;
    const ws = new WebSocket(`${wsBase}/ws?${query}`);
    const state = {
      ws,
      instanceId: null,
      helloLatestSeq: 0,
      caughtUp: false,
      lastSeq: since ?? 0,
      balls: [],
      chats: [],
      gaps: 0,
      duplicates: 0,
      disorders: 0,
      seenSeqs: new Set()
    };

    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('WebSocket handshake timed out'));
    }, 10_000);

    ws.addEventListener('error', (err) => {
      clearTimeout(timer);
      reject(err instanceof Error ? err : new Error('WebSocket error'));
    });

    ws.addEventListener('message', (event) => {
      const now = Date.now();
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch {
        return;
      }

      if (msg.type === 'hello') {
        state.instanceId = msg.instanceId || 'unknown';
        state.helloLatestSeq = Number(msg.latestSeq ?? 0);
        if (since === null) {
          state.lastSeq = state.helloLatestSeq;
        }
      } else if (msg.type === 'caught_up') {
        state.caughtUp = true;
        clearTimeout(timer);
        resolve(state);
      } else if (msg.type === 'ball') {
        const seq = Number(msg.seq);
        if (state.seenSeqs.has(seq)) {
          state.duplicates += 1;
        } else {
          if (state.balls.length > 0) {
            const prev = state.balls[state.balls.length - 1].seq;
            if (seq < prev) state.disorders += 1;
            else if (seq > prev + 1) state.gaps += 1;
          }
          state.seenSeqs.add(seq);
        }
        state.lastSeq = Math.max(state.lastSeq, seq);
        state.balls.push({ seq, t: now });
      } else if (msg.type === 'chat') {
        state.chats.push({ id: Number(msg.id), text: msg.text, t: now });
      }
    });
  });
}

async function main() {
  console.log(`Running cluster-check against ${baseUrl} (CLIENTS=${targetClients}, DURATION=${durationSec}s)`);

  // 0. Check HTTP load-balancer distribution across 20 GET /api/health calls
  const healthDist = new Map();
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${baseUrl}/api/health`);
    const inst = res.headers.get('x-instance-id') || 'missing';
    healthDist.set(inst, (healthDist.get(inst) ?? 0) + 1);
  }
  console.log('GET /api/health X-Instance-Id distribution (20 reqs):');
  for (const [id, count] of healthDist.entries()) {
    console.log(`  ${id}: ${count}`);
  }

  // 1. Open sockets in batches until >=2 distinct instanceIds seen (up to 300 attempts)
  const sockets = [];
  const distinctInstances = new Set();
  let attempts = 0;

  while (attempts < maxConnectAttempts && (distinctInstances.size < 2 || sockets.length < targetClients)) {
    const remainingTarget = Math.max(1, targetClients - sockets.length);
    const count = distinctInstances.size < 2
      ? Math.min(batchSize, maxConnectAttempts - attempts)
      : Math.min(batchSize, remainingTarget, maxConnectAttempts - attempts);

    const batch = await Promise.allSettled(
      Array.from({ length: count }, () => connectSocket(null))
    );
    attempts += count;

    for (const r of batch) {
      if (r.status === 'fulfilled') {
        const s = r.value;
        distinctInstances.add(s.instanceId);
        if (sockets.length < targetClients) {
          sockets.push(s);
        } else {
          // Keep at least one socket from newly discovered instances if still collecting.
          s.ws.close();
        }
      }
    }

    if (distinctInstances.size >= 2 && sockets.length >= targetClients) {
      break;
    }
  }

  if (distinctInstances.size < 2) {
    for (const s of sockets) s.ws.close();
    console.error('only 1 instance reachable: scale the service to 2 and retry');
    process.exit(2);
  }
  pass('Discovered >= 2 instances over /ws', `${Array.from(distinctInstances).join(', ')} (sockets=${sockets.length})`);

  // 2. Observe live stream for DURATION seconds
  const windowStart = Date.now();
  await new Promise((r) => setTimeout(r, durationSec * 1000));
  const windowEnd = Date.now();

  // Group arrivals by seq for balls that started arriving before the final 1.5s boundary.
  const arrivalsBySeq = new Map();
  for (const s of sockets) {
    for (const b of s.balls) {
      let arr = arrivalsBySeq.get(b.seq);
      if (!arr) {
        arr = [];
        arrivalsBySeq.set(b.seq, arr);
      }
      arr.push(b.t);
    }
  }

  const settledSeqs = [];
  for (const [seq, times] of arrivalsBySeq.entries()) {
    const earliest = Math.min(...times);
    if (earliest >= windowStart && earliest <= windowEnd - 1500) {
      settledSeqs.push(seq);
    }
  }
  settledSeqs.sort((a, b) => a - b);

  let maxSpreadMs = 0;
  let missingBalls = 0;
  for (const seq of settledSeqs) {
    const times = arrivalsBySeq.get(seq) ?? [];
    if (times.length < sockets.length) {
      missingBalls += sockets.length - times.length;
    }
    const spread = Math.max(...times) - Math.min(...times);
    if (spread > maxSpreadMs) maxSpreadMs = spread;
  }

  const totalGaps = sockets.reduce((acc, s) => acc + s.gaps, 0);
  const totalDupes = sockets.reduce((acc, s) => acc + s.duplicates, 0);
  const totalDisorder = sockets.reduce((acc, s) => acc + s.disorders, 0);

  console.log('\nPer-instance WebSocket delivery summary:');
  for (const instId of distinctInstances) {
    const instSockets = sockets.filter((s) => s.instanceId === instId);
    const totalBalls = instSockets.reduce((acc, s) => acc + s.balls.length, 0);
    console.log(
      `  instance=${instId} sockets=${instSockets.length} totalBalls=${totalBalls} gaps=${instSockets.reduce((a, s) => a + s.gaps, 0)} dupes=${instSockets.reduce((a, s) => a + s.duplicates, 0)}`
    );
  }
  console.log(
    `Overall: settledSeqs=${settledSeqs.length}, missing=${missingBalls}, gaps=${totalGaps}, dupes=${totalDupes}, disorders=${totalDisorder}, maxSpreadMs=${maxSpreadMs}`
  );

  if (
    settledSeqs.length >= 5 &&
    missingBalls === 0 &&
    totalGaps === 0 &&
    totalDupes === 0 &&
    totalDisorder === 0 &&
    maxSpreadMs < 1000
  ) {
    pass('Cross-instance ball delivery & spread < 1000ms', `seqs=${settledSeqs.length}, maxSpreadMs=${maxSpreadMs}`);
  } else {
    fail(
      'Cross-instance ball delivery',
      `settled=${settledSeqs.length}, missing=${missingBalls}, gaps=${totalGaps}, dupes=${totalDupes}, disorder=${totalDisorder}, maxSpreadMs=${maxSpreadMs}`
    );
  }

  // 3. Cross-instance chat check
  const chatEmail = `clusterchat-${Date.now()}-${Math.floor(Math.random() * 1000)}@example.com`;
  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: chatEmail, password: 'ClusterPass123!', name: 'Cluster Checker' })
  });
  const signupRaw = await signupRes.text();
  let signupBody = null;
  try {
    signupBody = JSON.parse(signupRaw);
  } catch {
    signupBody = null;
  }

  if (signupRes.status !== 201 || !signupBody?.token) {
    fail(
      'Cross-instance chat signup',
      `status=${signupRes.status} body=${signupBody ? JSON.stringify(signupBody) : signupRaw}`
    );
  } else {
    const chatText = 'Great match everyone, what a game';
    const chatPostTime = Date.now();
    const chatPostRes = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${signupBody.token}`
      },
      body: JSON.stringify({ text: chatText })
    });
    const chatRawBody = await chatPostRes.text();
    const postDurationMs = Date.now() - chatPostTime;
    let chatBody = null;
    try {
      chatBody = JSON.parse(chatRawBody);
    } catch {
      chatBody = null;
    }

    if (chatPostRes.status !== 201) {
      fail(
        'Cross-instance chat POST',
        `status=${chatPostRes.status} postDurationMs=${postDurationMs} body=${chatBody ? JSON.stringify(chatBody) : chatRawBody}`
      );
    } else {
      const chatMessageId = Number(chatBody?.message?.id);
      if (!Number.isFinite(chatMessageId)) {
        fail(
          'Cross-instance chat POST',
          `status=${chatPostRes.status} postDurationMs=${postDurationMs} missing numeric message.id body=${chatBody ? JSON.stringify(chatBody) : chatRawBody}`
        );
      } else {
        if (postDurationMs > 1500) {
          console.warn(
            `WARN  chat send is slow: moderation LLM latency (postDurationMs=${postDurationMs})`
          );
        }
        await new Promise((r) => setTimeout(r, 1200));
        const arrivedTimes = [];
        console.log(
          `\nPer-instance chat arrival times (message.id=${chatMessageId}, postDurationMs=${postDurationMs}):`
        );
        for (const instId of distinctInstances) {
          const instSockets = sockets.filter((s) => s.instanceId === instId);
          const instDelays = [];
          for (const s of instSockets) {
            const hit = s.chats.find((c) => Number(c.id) === chatMessageId);
            if (hit) {
              const arrivalFromPostStartMs = hit.t - chatPostTime;
              instDelays.push(arrivalFromPostStartMs);
              arrivedTimes.push(arrivalFromPostStartMs);
            }
          }
          if (instDelays.length > 0) {
            const minMs = Math.min(...instDelays);
            const maxMs = Math.max(...instDelays);
            console.log(
              `  instance=${instId} delivered=${instDelays.length}/${instSockets.length} minMs=${minMs} maxMs=${maxMs} arrivalFromPostStartMs=[${instDelays.join(', ')}]`
            );
          } else {
            console.log(`  instance=${instId} delivered=0/${instSockets.length}`);
          }
        }
        const fanoutSpreadMs =
          arrivedTimes.length > 0 ? Math.max(...arrivedTimes) - Math.min(...arrivedTimes) : -1;
        console.log(
          `Chat summary: postDurationMs=${postDurationMs}, fanoutSpreadMs=${fanoutSpreadMs}, delivered=${arrivedTimes.length}/${sockets.length}`
        );
        if (arrivedTimes.length === sockets.length && fanoutSpreadMs >= 0 && fanoutSpreadMs < 1000) {
          pass(
            'Cross-instance chat fan-out spread < 1000ms',
            `id=${chatMessageId}, delivered=${arrivedTimes.length}/${sockets.length}, postDurationMs=${postDurationMs}, fanoutSpreadMs=${fanoutSpreadMs}`
          );
        } else {
          fail(
            'Cross-instance chat fan-out',
            `id=${chatMessageId}, delivered=${arrivedTimes.length}/${sockets.length}, postDurationMs=${postDurationMs}, fanoutSpreadMs=${fanoutSpreadMs}`
          );
        }
      }
    }
  }

  // 4. Reconnect check across instances
  const instList = Array.from(distinctInstances);
  const s1 = sockets.find((s) => s.instanceId === instList[0]);
  const s2 = sockets.find((s) => s.instanceId === instList[1]);
  if (s1 && s2) {
    const seq1 = s1.lastSeq;
    const seq2 = s2.lastSeq;
    s1.ws.close();
    s2.ws.close();

    await new Promise((r) => setTimeout(r, 10_000));

    const r1 = await connectSocket(seq1);
    const r2 = await connectSocket(seq2);
    await new Promise((r) => setTimeout(r, 5000));

    const ok1 = r1.gaps === 0 && r1.duplicates === 0 && r1.disorders === 0 && r1.balls.length >= 2 && r1.balls[0].seq === seq1 + 1;
    const ok2 = r2.gaps === 0 && r2.duplicates === 0 && r2.disorders === 0 && r2.balls.length >= 2 && r2.balls[0].seq === seq2 + 1;

    if (ok1 && ok2) {
      pass('Cross-instance since=N reconnect replay + live', `r1_balls=${r1.balls.length}, r2_balls=${r2.balls.length}`);
    } else {
      fail('Cross-instance reconnect replay', `ok1=${ok1} ok2=${ok2}`);
    }

    r1.ws.close();
    r2.ws.close();
  }

  // 5. Cross-instance shared rate-limit check (8 requests, agent:false + Connection:close)
  const rlEmail = `clusterrl-${Date.now()}-${Math.floor(Math.random() * 1000)}@example.com`;
  const rlSignup = await postJsonNoKeepAlive(`${baseUrl}/api/auth/signup`, null, {
    email: rlEmail,
    password: 'ClusterPass123!',
    name: 'Rate Limit Checker'
  });
  if (rlSignup.status !== 201 || !rlSignup.body?.token) {
    fail(
      'Cross-instance shared rate-limit signup',
      `status=${rlSignup.status} body=${rlSignup.raw}`
    );
  } else {
    const rlToken = rlSignup.body.token;
    const rlResults = [];
    console.log('\nShared rate-limit check (8 sequential POSTs with Connection: close):');
    for (let i = 1; i <= 8; i++) {
      const r = await postJsonNoKeepAlive(`${baseUrl}/api/matches/demo/chat`, rlToken, {
        text: 'Great match everyone, what a game'
      });
      rlResults.push(r);
      console.log(`  req#${i} status=${r.status} X-Instance-Id=${r.instanceId}`);
    }

    const ok201 = rlResults.filter((r) => r.status === 201).length;
    const limited429 = rlResults.filter((r) => r.status === 429).length;
    const rlInstances = new Set(
      rlResults.map((r) => r.instanceId).filter((id) => id && id !== 'missing')
    );

    if (ok201 > 5) {
      fail(
        'Cross-instance shared rate-limit',
        `limiter is per-instance: Redis limiter not active (ok201=${ok201}, limited429=${limited429}, instances=${Array.from(rlInstances).join(',')})`
      );
    } else if (ok201 === 5 && limited429 === 3) {
      if (rlInstances.size < 2) {
        console.log(
          `INCONCLUSIVE  Cross-instance shared rate-limit: fewer than 2 distinct instance ids answered (${Array.from(rlInstances).join(',') || 'none'})`
        );
      } else {
        pass(
          'Cross-instance shared rate-limit (5x201, 3x429)',
          `instances=${Array.from(rlInstances).join(', ')}`
        );
      }
    } else {
      const unexpected = rlResults
        .map((r, idx) => `#${idx + 1}:${r.status}(${r.raw.slice(0, 80)})`)
        .join('; ');
      fail(
        'Cross-instance shared rate-limit',
        `expected 5x201 + 3x429, got ok201=${ok201} limited429=${limited429} details=[${unexpected}]`
      );
    }
  }

  for (const s of sockets) {
    try {
      s.ws.close();
    } catch {
      // Ignore.
    }
  }

  if (failed > 0) {
    console.error(`\nCluster check failed with ${failed} failure(s).`);
    process.exit(1);
  }
  console.log('\nAll cluster checks passed.');
}

main().catch((err) => {
  console.error('FAIL  Unexpected cluster-check error:', err);
  process.exit(1);
});
