import pg from 'pg';
import { buildApp } from './app.js';
import { cognitoAuthenticator } from './auth.js';
import { migrate, poolDb } from './db.js';
import { sesEmailSender } from './email.js';

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const db = poolDb(new pg.Pool({ connectionString: env('DATABASE_URL') }));
await migrate(db);

const app = await buildApp({
  db,
  authenticator: cognitoAuthenticator(env('COGNITO_USER_POOL_ID'), env('COGNITO_CLIENT_ID')),
  email: sesEmailSender(env('EMAIL_FROM')),
  appBaseUrl: env('APP_BASE_URL'),
  now: () => new Date(),
});

await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT ?? 3000) });
