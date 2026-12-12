// Demo data for the fixed MongoDB container. Upserts by _id make re-runs safe.

const demo = db.getSiblingDB("qd_demo");

demo.demo_events.createIndex({ event: 1 });

const events = ["query.slow", "query.failed", "export.done", "login", "query.fast"];
const regions = ["sh", "bj", "gz", "hz"];
const base = Date.UTC(2026, 11, 1);

for (let i = 1; i <= 120; i += 1) {
  demo.demo_events.updateOne(
    { _id: i },
    {
      $setOnInsert: {
        event: events[i % events.length],
        status: i % 5 === 1 || i % 11 === 0 ? "error" : "ok",
        latency_ms: i % 7 === 0 ? null : 10 + ((i * 37) % 490),
        success: i % 11 !== 0,
        created_at: new Date(base + i * 60_000),
        payload: {
          region: regions[i % regions.length],
          attempt: 1 + (i % 3),
        },
      },
    },
    { upsert: true },
  );
}
