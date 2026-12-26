/**
 * Cross-platform CLI helper for admins to activate temporary demo commentary boost.
 * Usage: BASE_URL=http://localhost:3000 ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/boost.mjs 10
 */
const minutesRaw = process.argv[2];
const minutes = Number(minutesRaw);

if (!minutesRaw || !Number.isInteger(minutes) || minutes < 1 || minutes > 20) {
  console.error('Usage: BASE_URL=... ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/boost.mjs <minutes 1..20>');
  process.exit(1);
}

const baseUrl = (process.env.BASE_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
const email = process.env.ADMIN_EMAIL;
const password = process.env.ADMIN_PASSWORD;

if (!email || !password) {
  console.error('ADMIN_EMAIL and ADMIN_PASSWORD environment variables are required.');
  process.exit(1);
}

async function main() {
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password })
  });

  if (!loginRes.ok) {
    const body = await loginRes.text();
    throw new Error(`Admin login failed (${loginRes.status}): ${body}`);
  }

  const loginJson = await loginRes.json();
  const token = loginJson?.token;
  if (!token) {
    throw new Error('Login response missing token');
  }

  const boostRes = await fetch(`${baseUrl}/api/admin/commentary-boost`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({ minutes })
  });

  const boostBody = await boostRes.text();
  if (!boostRes.ok) {
    throw new Error(`Boost request failed (${boostRes.status}): ${boostBody}`);
  }

  console.log(boostBody);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
