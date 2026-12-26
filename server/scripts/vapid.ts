/**
 * Generates a fresh VAPID key pair using web-push and prints copy-pasteable environment variables.
 * Run once during setup: npm run vapid
 */
import * as webpush from 'web-push';

const keys = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${keys.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${keys.privateKey}`);
console.log('VAPID_SUBJECT=mailto:admin@krikbuzz.local');
