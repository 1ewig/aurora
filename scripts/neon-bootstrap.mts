/**
 * neon-bootstrap.mts
 * ==================
 *
 * Provisions the Aurora backend on Neon from a single organization API key:
 *
 *   1. Validates the API key and lists the organization's projects
 *   2. Creates the project (Postgres + default branch) and waits until ready
 *   3. Verifies object storage is available on the branch's region
 *   4. Creates a storage credential (storage:read + storage:write)
 *   5. Creates the media bucket with the requested access level
 *   6. Runs a real upload -> read -> anonymous read -> delete round-trip
 *   7. Resolves the pooled and direct connection strings
 *   8. Writes the connection strings and S3 credentials into .env.local
 *
 * Usage:
 *   NEON_API_KEY=napi_... bun scripts/neon-bootstrap.mts
 *   bun scripts/neon-bootstrap.mts --region aws-us-east-1 --project aurora
 *   bun scripts/neon-bootstrap.mts --dry-run          # validate + show plan only
 *   bun scripts/neon-bootstrap.mts --project-id <id>  # re-attach to an existing project
 *   bun scripts/neon-bootstrap.mts --force-new        # allow a duplicate project name
 *
 * Options:
 *   --org-id <id>       Organization ID (defaults to the key's org / NEON_ORG_ID)
 *   --region <region>   Project region (default: aws-us-east-1; must support object storage)
 *   --project <name>    Project name (default: aurora)
 *   --project-id <id>   Re-attach to an existing project instead of creating one
 *   --bucket <name>     Media bucket name (default: aurora-media)
 *   --access <level>    Bucket access level: public_read | private (default: public_read)
 *   --pg-version <n>    Postgres major version (default: Neon default)
 *   --dry-run           Print the plan, mutate nothing
 *   --force-new         Create the project even if one with the same name exists
 *   --no-env            Skip writing .env.local
 *
 * The API key is never written to disk. Storage credentials are shown once by
 * Neon, so they are written straight into .env.local (gitignored) and masked
 * in all console output.
 */

import { createNeonClient } from "@neon/sdk";
import type { Project } from "@neon/sdk";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import * as path from "path";
import { loadDotenv, upsertEnvFile } from "./lib/env-file.mts";

// ════════════════════════════════════════════════════════
//  Defaults & argument parsing
// ════════════════════════════════════════════════════════

const DEFAULT_REGION = "aws-us-east-1";
const DEFAULT_PROJECT = "aurora";
const DEFAULT_BUCKET = "aurora-media";
const PROBE_KEY = "_bootstrap/probe.txt";

const ENV_PATH = path.resolve(process.cwd(), ".env.local");

type BucketAccess = "private" | "public_read";

interface Options {
  orgId?: string;
  region: string;
  project: string;
  projectId?: string;
  bucket: string;
  access: BucketAccess;
  pgVersion?: number;
  dryRun: boolean;
  forceNew: boolean;
  writeEnv: boolean;
}

function parseArgs(argv: string[]): Options {
  const opts = new Map<string, string>();
  const flags = new Set<string>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;

    const eq = arg.indexOf("=");
    if (eq !== -1) {
      opts.set(arg.slice(2, eq), arg.slice(eq + 1));
      continue;
    }

    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith("--")) {
      opts.set(arg.slice(2), next);
      i++;
    } else {
      flags.add(arg.slice(2));
    }
  }

  const access = (opts.get("access") ?? "public_read") as BucketAccess;
  if (access !== "private" && access !== "public_read") {
    fail(`Invalid --access "${access}". Use "public_read" or "private".`);
  }

  if (flags.has("help")) {
    console.log(`
Usage: NEON_API_KEY=napi_... bun scripts/neon-bootstrap.mts [options]

  --org-id <id>      Organization ID (default: the key's organization)
  --region <region>  Project region (default: ${DEFAULT_REGION})
  --project <name>   Project name (default: ${DEFAULT_PROJECT})
  --project-id <id>  Re-attach to an existing project instead of creating one
  --bucket <name>    Media bucket name (default: ${DEFAULT_BUCKET})
  --access <level>   public_read | private (default: public_read)
  --pg-version <n>   Postgres major version (default: Neon default)
  --dry-run          Print the plan, mutate nothing
  --force-new        Create the project even if one with the same name exists
  --no-env           Skip writing .env.local
`);
    process.exit(0);
  }

  const pgVersionRaw = opts.get("pg-version");
  const pgVersion = pgVersionRaw === undefined ? undefined : Number(pgVersionRaw);
  if (pgVersion !== undefined && !Number.isInteger(pgVersion)) {
    fail(`Invalid --pg-version "${pgVersionRaw}". Expected an integer.`);
  }

  return {
    orgId: opts.get("org-id") ?? process.env.NEON_ORG_ID ?? undefined,
    region: opts.get("region") ?? DEFAULT_REGION,
    project: opts.get("project") ?? DEFAULT_PROJECT,
    projectId: opts.get("project-id"),
    bucket: opts.get("bucket") ?? DEFAULT_BUCKET,
    access,
    pgVersion,
    dryRun: flags.has("dry-run"),
    forceNew: flags.has("force-new"),
    writeEnv: !flags.has("no-env"),
  };
}

// ════════════════════════════════════════════════════════
//  Small helpers
// ════════════════════════════════════════════════════════

function fail(message: string): never {
  console.error(`\n✗ ${message}\n`);
  process.exit(1);
}

function step(message: string) {
  console.log(`\n→ ${message}`);
}

function ok(message: string) {
  console.log(`  ✓ ${message}`);
}

function info(message: string) {
  console.log(`  · ${message}`);
}

function warn(message: string) {
  console.log(`  ! ${message}`);
}

function mask(secret: string): string {
  return secret.length <= 12 ? "****" : `${secret.slice(0, 8)}…${secret.slice(-4)}`;
}

/** Masks credentials when values are echoed to the console instead of written. */
function displayValue(key: string, value: string): string {
  if (key === "AWS_SECRET_ACCESS_KEY" || key === "AWS_ACCESS_KEY_ID") {
    return mask(value);
  }
  if (key === "DATABASE_URL" || key === "DATABASE_URL_UNPOOLED") {
    const url = new URL(value);
    if (url.password) url.password = "****";
    return url.toString();
  }
  return value;
}

/**
 * Strips query parameters that the `pg` driver cannot send (channel_binding is
 * a libpq-only parameter) and makes sure SSL is requested.
 */
function sanitizeConnectionString(uri: string): string {
  const url = new URL(uri);
  url.searchParams.delete("channel_binding");
  if (!url.searchParams.has("sslmode")) url.searchParams.set("sslmode", "require");
  return url.toString();
}

async function anonymousGet(url: string): Promise<{ status: number; body: string }> {
  const res = await fetch(url);
  return { status: res.status, body: await res.text() };
}

// ════════════════════════════════════════════════════════
//  Main
// ════════════════════════════════════════════════════════

async function main() {
  loadDotenv(ENV_PATH);

  const options = parseArgs(process.argv.slice(2));

  const apiKey = process.env.NEON_API_KEY?.trim();
  if (!apiKey) {
    fail(
      "NEON_API_KEY is not set.\n" +
        "  Create an organization API key in the Neon Console (Organization → Settings → API keys), then run:\n" +
        '    $env:NEON_API_KEY="napi_..."; bun scripts/neon-bootstrap.mts',
    );
  }

  const neon = createNeonClient({
    apiKey,
    orgId: options.orgId,
    throwOnError: true,
    wait: { timeoutMs: 300_000 },
  });

  console.log("\n=== Aurora → Neon bootstrap ===");
  if (options.projectId) {
    info(`project: ${options.projectId} (re-attaching)`);
  } else {
    info(`region:  ${options.region}`);
    info(`project: ${options.project}`);
  }
  info(`bucket:  ${options.bucket} (${options.access})`);
  if (options.dryRun) warn("dry run — nothing will be created or written");

  /*
   * 1. Validate the key and guard against duplicate project names in one pass.
   * Organization API keys are not guaranteed to expose /users/me, so the
   * project list is the cheapest call that proves the key is accepted.
   */
  step(`Validating API key and looking for a project named "${options.project}"`);
  let duplicate: { id: string; name: string } | undefined;
  let projectCount = 0;
  try {
    for await (const project of neon.projects.list({ limit: 100 })) {
      projectCount++;
      if (project.name === options.project) {
        duplicate = { id: project.id, name: project.name };
        break;
      }
    }
  } catch (err) {
    fail(
      `Neon rejected the API key or the request.\n  ${(err as Error).message}\n` +
        "  Check that NEON_API_KEY is an organization API key with project-create permission.",
    );
  }
  ok(`key accepted — ${projectCount} project(s) visible`);

  if (options.projectId) {
    const target = await neon.projects.get({ projectId: options.projectId }).catch(
      (err: unknown): never =>
        fail(
          `Project "${options.projectId}" is not accessible with this API key.\n  ${
            (err as Error).message
          }`,
        ),
    );
    ok(`re-attaching to existing project ${target.id} (${target.name})`);

    if (options.dryRun) {
      console.log("\nDry run complete. No project, bucket, or env changes were made.\n");
      return;
    }
  } else {
    if (duplicate && !options.forceNew) {
      fail(
        `A project named "${duplicate.name}" already exists (id: ${duplicate.id}).\n` +
          "  Pass --project-id <id> to re-attach to it, --force-new to create another, or --project <other-name>.",
      );
    }
    if (duplicate) warn("existing project found, creating a duplicate (--force-new)");

    if (options.dryRun) {
      console.log("\nDry run complete. No project, bucket, or env changes were made.\n");
      return;
    }
  }

  // 2. Create the project, or resolve the existing one, then get a pooled URI
  let project: Project;
  let pooledUri: string;

  if (options.projectId) {
    step(`Re-attaching to project ${options.projectId}`);
    project = await neon.projects.get({ projectId: options.projectId });
    pooledUri = await neon.postgres.connectionString({
      projectId: project.id,
      pooled: true,
    });
    ok(`${project.id} (Postgres ${project.pg_version}, ${project.region_id})`);
  } else {
    step("Creating project (this can take up to a minute)");
    const created = await neon.projects.createAndConnect({
      name: options.project,
      region_id: options.region,
      org_id: options.orgId,
      pg_version: options.pgVersion,
      pooled: true,
    });
    project = created.project;
    pooledUri = created.connectionString;
    ok(`${project.id} (Postgres ${project.pg_version}, ${project.region_id})`);
  }

  const branch = await neon.branches.getDefault({ projectId: project.id });
  ok(`branch ${branch.id} (${branch.name})`);

  // 3. Object storage availability
  step("Checking object storage on the branch");
  const storage = await neon.storage
    .get({ projectId: project.id, branchId: branch.id })
    .catch((err: unknown): never => {
      fail(
        `Object storage is not available for this project.\n` +
          `  ${(err as Error).message}\n` +
          `  Object storage is only available in aws-us-east-1, aws-us-east-2, aws-eu-central-1, aws-ap-southeast-1.\n` +
          `  Re-run with --region <supported region>.`,
      );
    });
  ok(`endpoint ${storage.s3_endpoint} (region ${storage.region})`);

  // 4. Storage credential (secrets are returned once, so write them to env below)
  step("Creating storage credential (storage:read + storage:write)");
  const credential = await neon.credentials.create({
    projectId: project.id,
    branchId: branch.id,
    name: "aurora-app",
    scopes: ["storage:read", "storage:write"],
    principal_type: "user",
  });
  ok(
    `credential ${credential.token_id_short} (secret ${mask(credential.s3_secret_access_key)})`,
  );

  // 5. Bucket
  step(`Ensuring bucket "${options.bucket}"`);
  const buckets = await neon.storage.buckets.list({
    projectId: project.id,
    branchId: branch.id,
  });
  const existingBucket = buckets.find((b) => b.name === options.bucket);
  let bucketAccess: string;
  if (existingBucket) {
    bucketAccess = existingBucket.access_level;
    ok(`already exists (${existingBucket.access_level})`);
    if (existingBucket.access_level !== options.access) {
      warn(
        `existing access level is "${existingBucket.access_level}", not "${options.access}".\n` +
          "    Access level can't be changed in place — create a new bucket instead.",
      );
    }
  } else {
    const created = await neon.storage.buckets.create({
      projectId: project.id,
      branchId: branch.id,
      name: options.bucket,
      access_level: options.access,
    });
    bucketAccess = created.access_level;
    ok(`created (${created.access_level})`);
  }

  // 6. Round-trip probe with the same S3 client configuration the app will use
  step("Verifying bucket with an upload → read → anonymous read → delete round-trip");
  const s3 = new S3Client({
    region: storage.region,
    endpoint: storage.s3_endpoint,
    credentials: {
      accessKeyId: credential.token_id,
      secretAccessKey: credential.s3_secret_access_key,
    },
    forcePathStyle: true,
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });

  const probeBody = `aurora bootstrap probe ${new Date().toISOString()}`;
  const base = storage.s3_endpoint.replace(/\/$/, "");
  const publicUrl = `${base}/${options.bucket}/${PROBE_KEY}`;

  await s3.send(
    new PutObjectCommand({
      Bucket: options.bucket,
      Key: PROBE_KEY,
      Body: probeBody,
      ContentType: "text/plain",
    }),
  );
  ok("PutObject");

  const got = await s3.send(
    new GetObjectCommand({ Bucket: options.bucket, Key: PROBE_KEY }),
  );
  const gotBody = await got.Body?.transformToString();
  if (gotBody !== probeBody) {
    fail(`GetObject returned unexpected content: ${JSON.stringify(gotBody)}`);
  }
  ok("GetObject");

  if (bucketAccess === "public_read") {
    const anon = await anonymousGet(publicUrl);
    if (anon.status !== 200 || anon.body !== probeBody) {
      fail(
        `Anonymous read failed (HTTP ${anon.status}).\n` +
          `  URL: ${publicUrl}\n` +
          "  The bucket may not be public_read, or the org is missing the storage entitlement.",
      );
    }
    ok(`anonymous read ${publicUrl}`);
  } else {
    info("skipping anonymous read (bucket is private)");
  }

  await s3.send(
    new DeleteObjectCommand({ Bucket: options.bucket, Key: PROBE_KEY }),
  );
  ok("DeleteObject");

  // 7. Connection strings (pooled for the app, direct for schema scripts)
  step("Resolving connection strings");
  const direct = await neon.postgres.connectionString({
    projectId: project.id,
    pooled: false,
  });
  const pooledUrl = sanitizeConnectionString(pooledUri);
  const directUrl = sanitizeConnectionString(direct);
  ok(`pooled  ${new URL(pooledUrl).hostname}`);
  ok(`direct  ${new URL(directUrl).hostname}`);

  // 8. Env wiring
  const envValues: Record<string, string> = {
    DATABASE_URL: pooledUrl,
    DATABASE_URL_UNPOOLED: directUrl,
    AWS_ENDPOINT_URL_S3: base,
    AWS_ACCESS_KEY_ID: credential.token_id,
    AWS_SECRET_ACCESS_KEY: credential.s3_secret_access_key,
    AWS_REGION: storage.region,
    STORAGE_BUCKET: options.bucket,
    NEXT_PUBLIC_STORAGE_BASE_URL: base,
    NEON_PROJECT_ID: project.id,
    NEON_BRANCH_ID: branch.id,
  };

  if (options.writeEnv) {
    step(`Writing ${Object.keys(envValues).length} values to .env.local`);
    upsertEnvFile(ENV_PATH, envValues);
    ok(".env.local updated (other keys preserved; InsForge keys left in place)");
  } else {
    step("Skipping .env.local (--no-env). Values:");
    for (const [key, value] of Object.entries(envValues)) {
      console.log(`  ${key}=${displayValue(key, value)}`);
    }
  }

  console.log(`
=== Done ===
  project   ${project.id}
  branch    ${branch.id}
  bucket    ${options.bucket} (${bucketAccess})
  region    ${project.region_id}
  endpoint  ${base}

Next:
  bun scripts/setup-db.js        # after the schema is ported off InsForge
  bun scripts/upload-and-seed.mts
`);
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`\n✗ Bootstrap failed: ${message}\n`);
  process.exit(1);
});
