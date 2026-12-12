/**
 * setup-db.mts
 * ============
 *
 * Creates the Better Auth schema and its tables, then applies the app schema
 * from scripts/create-tables.sql. Safe to run repeatedly.
 *
 * Usage:
 *   bun scripts/setup-db.mts
 */

import { Client } from "pg";
import * as fs from "fs";
import * as path from "path";
import { loadDotenv } from "./lib/env-file.mts";

const dotenvPath = path.resolve(process.cwd(), ".env.local");
loadDotenv(dotenvPath);

const DATABASE_URL =
  process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error(
    "Error: DATABASE_URL_UNPOOLED (or DATABASE_URL) not found in .env.local",
  );
  process.exit(1);
}

const BETTER_AUTH_DDL = [
  `CREATE SCHEMA IF NOT EXISTS better_auth`,
  `CREATE TABLE IF NOT EXISTS better_auth."user" (
    id TEXT PRIMARY KEY,
    name TEXT,
    email TEXT NOT NULL UNIQUE,
    "emailVerified" BOOLEAN NOT NULL DEFAULT FALSE,
    image TEXT,
    role TEXT NOT NULL DEFAULT 'user',
    ls_customer_id TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS better_auth.session (
    id TEXT PRIMARY KEY,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    token TEXT NOT NULL UNIQUE,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "userId" TEXT NOT NULL REFERENCES better_auth."user"(id) ON DELETE CASCADE
  )`,
  `CREATE TABLE IF NOT EXISTS better_auth.account (
    id TEXT PRIMARY KEY,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "userId" TEXT NOT NULL REFERENCES better_auth."user"(id) ON DELETE CASCADE,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "idToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMPTZ,
    "refreshTokenExpiresAt" TIMESTAMPTZ,
    scope TEXT,
    password TEXT,
    "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS better_auth.verification (
    id TEXT PRIMARY KEY,
    identifier TEXT NOT NULL,
    value TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "createdAt" TIMESTAMPTZ,
    "updatedAt" TIMESTAMPTZ
  )`,
  `CREATE TABLE IF NOT EXISTS better_auth."rateLimit" (
    id TEXT PRIMARY KEY,
    key TEXT NOT NULL,
    count INTEGER NOT NULL,
    "lastRequest" BIGINT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_user_role ON better_auth."user"(role)`,
  `CREATE INDEX IF NOT EXISTS idx_user_ls_customer_id ON better_auth."user"(ls_customer_id)`,
];

async function run() {
  const client = new Client({ connectionString: DATABASE_URL });
  try {
    await client.connect();

    console.log("Creating Better Auth schema and tables...");
    for (const statement of BETTER_AUTH_DDL) {
      await client.query(statement);
    }

    console.log("Applying scripts/create-tables.sql...");
    const schemaSql = fs.readFileSync(
      path.resolve(process.cwd(), "scripts", "create-tables.sql"),
      "utf-8",
    );
    await client.query(schemaSql);

    console.log("Database setup complete.");
  } catch (e: any) {
    console.error("Setup failed:", e.message);
    process.exitCode = 1;
  } finally {
    await client.end();
  }
}

run();
