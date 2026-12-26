/**
 * Cross-platform contract smoke test for a running Krikbuzz Live server.
 * Uses Node 22 built-in fetch with zero external dependencies and exits non-zero on failure.
 */
const baseUrl = (process.env.BASE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const adminEmail = process.env.ADMIN_EMAIL;
const adminPassword = process.env.ADMIN_PASSWORD;

let failed = 0;

function pass(name, detail = '') {
  console.log(`PASS  ${name}${detail ? ` (${detail})` : ''}`);
}

function fail(name, reason) {
  failed += 1;
  console.error(`FAIL  ${name}: ${reason}`);
}

async function req(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });
  const text = await res.text();
  let body = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    body = text;
  }
  return { status: res.status, body };
}

function assertStrictlyIncreasing(arr) {
  for (let i = 1; i < arr.length; i++) {
    if (!(arr[i].seq > arr[i - 1].seq)) {
      return false;
    }
  }
  return true;
}

async function run() {
  // 1. Health
  const health = await req('/api/health');
  if (health.status === 200 && health.body?.status === 'ok') {
    pass('GET /api/health');
  } else {
    fail('GET /api/health', `status=${health.status} body=${JSON.stringify(health.body)}`);
  }

  // 2. Signup
  const uniqueEmail = `smoke-${Date.now()}-${Math.floor(Math.random() * 10000)}@example.com`;
  const password = 'SmokePass123!';
  const signup = await req('/api/auth/signup', {
    method: 'POST',
    body: JSON.stringify({ email: uniqueEmail, password, name: 'Smoke Tester', role: 'admin' })
  });
  if (signup.status === 201 && signup.body?.token && signup.body?.user?.role === 'fan') {
    pass('POST /api/auth/signup', `role=${signup.body.user.role}`);
  } else {
    fail('POST /api/auth/signup', `status=${signup.status} body=${JSON.stringify(signup.body)}`);
  }

  // 3. Login
  const login = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email: uniqueEmail, password })
  });
  const fanToken = login.body?.token;
  if (login.status === 200 && fanToken) {
    pass('POST /api/auth/login');
  } else {
    fail('POST /api/auth/login', `status=${login.status} body=${JSON.stringify(login.body)}`);
  }

  // 4. /me
  const me = await req('/api/auth/me', {
    headers: { Authorization: `Bearer ${fanToken}` }
  });
  if (me.status === 200 && me.body?.user?.email === uniqueEmail) {
    pass('GET /api/auth/me');
  } else {
    fail('GET /api/auth/me', `status=${me.status} body=${JSON.stringify(me.body)}`);
  }

  // 5. Matches includes demo
  const matches = await req('/api/matches');
  const hasDemo = Array.isArray(matches.body?.matches) && matches.body.matches.some((m) => m.id === 'demo');
  if (matches.status === 200 && hasDemo) {
    pass('GET /api/matches includes demo');
  } else {
    fail('GET /api/matches includes demo', `status=${matches.status}`);
  }

  // 6. balls?since=0 non-empty & strictly increasing seq
  const balls1 = await req('/api/matches/demo/balls?since=0');
  const list1 = balls1.body?.balls;
  if (
    balls1.status === 200 &&
    Array.isArray(list1) &&
    list1.length > 0 &&
    assertStrictlyIncreasing(list1)
  ) {
    pass('GET /api/matches/demo/balls?since=0', `count=${list1.length}, latestSeq=${balls1.body.latestSeq}`);
  } else {
    fail('GET /api/matches/demo/balls?since=0', `status=${balls1.status} count=${list1?.length ?? 0}`);
  }

  const firstLatestSeq = balls1.body?.latestSeq ?? 0;

  // 7. Wait 8 seconds and confirm at least 2 NEW balls appeared
  await new Promise((r) => setTimeout(r, 8000));
  const newBalls = await req(`/api/matches/demo/balls?since=${firstLatestSeq}`);
  const arrived = newBalls.body?.balls?.length ?? 0;
  if (newBalls.status === 200 && arrived >= 2 && assertStrictlyIncreasing(newBalls.body.balls)) {
    pass('Simulator produced >= 2 new balls in 8s', `new=${arrived}, latestSeq=${newBalls.body.latestSeq}`);
  } else {
    fail('Simulator produced >= 2 new balls in 8s', `new=${arrived}, status=${newBalls.status}`);
  }

  const currentLatest = newBalls.body?.latestSeq ?? firstLatestSeq;

  // 8a. since=<L> returns only seq > L in strictly increasing order (0+ balls allowed)
  const replaySinceL = await req(`/api/matches/demo/balls?since=${currentLatest}`);
  const ballsSinceL = replaySinceL.body?.balls;
  if (
    replaySinceL.status === 200 &&
    Array.isArray(ballsSinceL) &&
    ballsSinceL.every((b) => typeof b.seq === 'number' && b.seq > currentLatest) &&
    assertStrictlyIncreasing(ballsSinceL)
  ) {
    pass(
      'GET /api/matches/demo/balls?since=<L> returns strictly increasing seq > L',
      `count=${ballsSinceL.length}`,
    );
  } else {
    fail(
      'GET /api/matches/demo/balls?since=<L> returns strictly increasing seq > L',
      `status=${replaySinceL.status} len=${ballsSinceL?.length}`,
    );
  }

  // 8b. since=<L + 1000000> returns empty array with HTTP 200
  const farFutureSince = currentLatest + 1_000_000;
  const emptyReplay = await req(`/api/matches/demo/balls?since=${farFutureSince}`);
  if (emptyReplay.status === 200 && Array.isArray(emptyReplay.body?.balls) && emptyReplay.body.balls.length === 0) {
    pass('GET /api/matches/demo/balls?since=<L+1000000> returns empty');
  } else {
    fail(
      'GET /api/matches/demo/balls?since=<L+1000000> returns empty',
      `status=${emptyReplay.status} len=${emptyReplay.body?.balls?.length}`,
    );
  }

  // 9. since=abc -> 400
  const badSince = await req('/api/matches/demo/balls?since=abc');
  if (badSince.status === 400) {
    pass('GET /api/matches/demo/balls?since=abc -> 400');
  } else {
    fail('GET /api/matches/demo/balls?since=abc -> 400', `status=${badSince.status}`);
  }

  // 10. unknown match -> 404
  const unknown = await req('/api/matches/unknown-match-999/balls');
  if (unknown.status === 404) {
    pass('GET /api/matches/unknown-match-999/balls -> 404');
  } else {
    fail('GET /api/matches/unknown-match-999/balls -> 404', `status=${unknown.status}`);
  }

  // 11. /simulate as fan -> 403
  const fanSim = await req('/api/matches/demo/simulate', {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanToken}` },
    body: JSON.stringify({ action: 'tick' })
  });
  if (fanSim.status === 403) {
    pass('POST /api/matches/demo/simulate as fan -> 403');
  } else {
    fail('POST /api/matches/demo/simulate as fan -> 403', `status=${fanSim.status}`);
  }

  // 12. /simulate as admin -> 200 (if env provided)
  if (adminEmail && adminPassword) {
    const adminLogin = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email: adminEmail, password: adminPassword })
    });
    const adminToken = adminLogin.body?.token;
    if (adminLogin.status !== 200 || !adminToken) {
      fail(
        'POST /api/auth/login (admin)',
        `admin login failed (HTTP ${adminLogin.status}): check ADMIN_EMAIL / ADMIN_PASSWORD`
      );
    } else {
      const adminSim = await req('/api/matches/demo/simulate', {
        method: 'POST',
        headers: { Authorization: `Bearer ${adminToken}` },
        body: JSON.stringify({ action: 'tick' })
      });
      if (adminSim.status === 200 && adminSim.body?.ok === true) {
        pass('POST /api/matches/demo/simulate as admin -> 200', `latestSeq=${adminSim.body.latestSeq}`);
      } else {
        fail('POST /api/matches/demo/simulate as admin -> 200', `sim=${adminSim.status}`);
      }
    }
  } else {
    console.log('SKIP  Admin simulate check (ADMIN_EMAIL / ADMIN_PASSWORD not provided)');
  }

  if (failed > 0) {
    console.error(`\nSmoke test finished with ${failed} failure(s).`);
    process.exit(1);
  }
  console.log('\nAll smoke checks passed.');
}

run().catch((err) => {
  console.error('FAIL  Unexpected smoke script error:', err);
  process.exit(1);
});
