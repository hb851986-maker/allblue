// Bun 1.5.0 examples for allblue. Run all examples or pass names such as serve redis.
import assert from "node:assert/strict";
import { RedisClient, SQL } from "bun";

async function serveExample() {
  const bodyReady = Promise.withResolvers<void>();
  const encoder = new TextEncoder();
  const server = Bun.serve({
    hostname: "localhost",
    port: 0,
    routes: {
      "/report": () =>
        new Response(
          new ReadableStream<Uint8Array>({
            async pull(controller) {
              await bodyReady.promise;
              controller.enqueue(encoder.encode("ready\n"));
              controller.close();
            },
          }),
          { headers: { "content-type": "text/plain; charset=utf-8" } },
        ),
    },
  });

  try {
    // Fetch receives the status and headers while the first body chunk is pending.
    const response = await fetch(new URL("/report", server.url), {
      signal: AbortSignal.timeout(5_000),
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type") ?? "", /^text\/plain/);
    bodyReady.resolve();
    assert.equal(await response.text(), "ready\n");
    console.log(
      `serve: development=${server.development}, headers received before body`,
    );
  } finally {
    bodyReady.resolve();
    await server.stop(true);
  }
}

async function archiveExample() {
  const before = "theme=light\nlocale=ko\n";
  const after = "theme=dark\nlocale=ko\n";
  const patch = Bun.diff.createPatch(before, after, {
    oldFileName: "settings.ini",
  });

  const archive = new Bun.Archive(
    { "settings.ini": after, "settings.patch": patch },
    { format: "zip" },
  );
  const files = await new Bun.Archive(await archive.bytes()).files();
  const savedSettings = files.get("settings.ini");
  const savedPatch = files.get("settings.patch");
  assert.ok(savedSettings && savedPatch);
  assert.equal(await savedSettings.text(), after);
  assert.equal(Bun.diff.applyPatch(before, await savedPatch.text()), after);
  console.log("archive: created a ZIP and applied the patch read back from it");
}

async function promiseExample() {
  const summary = await Promise.allKeyed({
    readings: Promise.resolve(2),
    unit: Promise.resolve("Wh"),
  });
  // Bun 1.5.0 returns a null-prototype result from allKeyed.
  assert.deepEqual({ ...summary }, { readings: 2, unit: "Wh" });

  const states = await Promise.allSettledKeyed({
    local: Promise.resolve(42),
    backup: Promise.reject(new Error("backup unavailable")),
  });
  assert.equal(states.local.status, "fulfilled");
  assert.equal(states.backup.status, "rejected");
  console.log(
    `promises: ${summary.readings} readings, local ${states.local.status}, backup ${states.backup.status}`,
  );
}

async function moduleExample() {
  const handlers = import.meta.glob("./examples/bun-1.5.0/handlers/*.ts", {
    import: "run",
  });
  assert.equal(Object.keys(handlers).length, 2);
  const run = await handlers["./examples/bun-1.5.0/handlers/status.ts"]();
  assert.ok(typeof run === "function");
  assert.equal(run(), "ready");
  console.log("modules: found two handlers and loaded status on demand");
}

async function postgresExample() {
  const url = Bun.env.BUN_DEMO_PG_URL;
  if (!url) {
    console.log("postgres: set BUN_DEMO_PG_URL to run the PostgreSQL example");
    return;
  }

  const db = new SQL(url, { max: 1 });
  try {
    await db`CREATE TEMP TABLE allblue_demo_readings (units integer NOT NULL)`;
    await new Blob(["12\n30\n"])
      .stream()
      .pipeTo(
        db`COPY pg_temp.allblue_demo_readings (units) FROM STDIN (FORMAT csv)`.writable(),
      );

    // Reserve the only connection so the INSERT waits in the pool queue.
    const reserved = await db.reserve();
    let cancelled: Promise<void>;
    try {
      const query =
        db`INSERT INTO pg_temp.allblue_demo_readings VALUES (99)`.execute();
      cancelled = assert.rejects(Promise.resolve(query), {
        code: "ERR_POSTGRES_QUERY_CANCELLED",
      });
      query.cancel();
    } finally {
      await reserved.release();
    }
    await cancelled;

    const [result] = await db`
      SELECT count(*)::integer AS rows, sum(units)::integer AS total
      FROM pg_temp.allblue_demo_readings
    `;
    assert.deepEqual(result, { rows: 2, total: 42 });
    console.log(
      `postgres: ${result.rows} rows, total=${result.total}, queued insert cancelled`,
    );
  } finally {
    await db.close();
  }
}

async function redisExample() {
  const url = Bun.env.BUN_DEMO_REDIS_URL;
  if (!url) {
    console.log("redis: set BUN_DEMO_REDIS_URL to run the Redis example");
    return;
  }

  const client = new RedisClient(url, { maxRetries: 0 });
  const key = `allblue:1.5.0:${crypto.randomUUID()}`;
  const bytes = new Uint8Array([0xff, 0x00, 0x61]);

  try {
    await client.hset(key, "payload", bytes);
    await client.expire(key, 60);
    const value = await client.hget(key, "payload", { buffer: true });
    assert.ok(Buffer.isBuffer(value));
    assert.deepEqual(value, Buffer.from(bytes));
    console.log(`redis: Buffer ${value.toString("hex")}`);
  } finally {
    try {
      if (client.connected) await client.del(key);
    } finally {
      client.close();
    }
  }
}

const examples = new Map<string, () => Promise<void>>([
  ["serve", serveExample],
  ["archive", archiveExample],
  ["promises", promiseExample],
  ["modules", moduleExample],
  ["postgres", postgresExample],
  ["redis", redisExample],
]);

if (import.meta.main) {
  if (!Bun.semver.satisfies(Bun.version, ">=1.5.0")) {
    throw new Error(`Bun 1.5.0 or newer is required. Found ${Bun.version}.`);
  }

  const args = Bun.argv.slice(2);
  const selected = args.length === 0 ? [...examples.keys()] : args;
  const run = selected.map((name) => {
    const example = examples.get(name);
    if (!example)
      throw new Error(`Choose from ${[...examples.keys()].join(", ")}.`);
    return example;
  });

  for (const example of run) await example();
}
