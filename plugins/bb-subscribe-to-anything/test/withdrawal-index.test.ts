import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Sqlite from "better-sqlite3";
import { Store, type Database } from "../store.ts";

const query = "SELECT body FROM findings WHERE json_extract(body,'$.withdraw_pending')=1 AND id>? ORDER BY id LIMIT 100";
const rows = (db: Sqlite.Database, cursor = "") =>
  (db.prepare(query).all(cursor) as { body: string }[]).map(row => JSON.parse(row.body));

test("withdrawal discovery searches the pending index instead of retained finding bodies", () => {
  const db = new Sqlite(":memory:");
  try {
    const store = new Store(db as unknown as Database);
    const insert = db.prepare("INSERT INTO findings VALUES (?,?,?,?)");
    db.transaction(() => {
      for (let i = 0; i < 2500; i++) insert.run(`old-${i}`, "subscription", String(i), JSON.stringify({
        id: `old-${i}`, delivery: "accepted", evidence: "retained evidence ".repeat(256),
      }));
    })();
    assert.deepEqual(store.withdrawals(), []);
    const plan = db.prepare("EXPLAIN QUERY PLAN " + query).all("") as { detail: string }[];
    assert.ok(plan.some(row => /SEARCH findings USING INDEX finding_withdrawal/.test(row.detail)), JSON.stringify(plan));
    // Both the original unpaged reader and the current keyset reader use it.
    const legacy = db.prepare("EXPLAIN QUERY PLAN SELECT body FROM findings WHERE json_extract(body,'$.withdraw_pending')=1 LIMIT 100").all() as { detail: string }[];
    assert.ok(legacy.some(row => /USING INDEX finding_withdrawal/.test(row.detail)), JSON.stringify(legacy));
  } finally { db.close(); }
});

test("index migration and reopen preserve complete cancellation records and pagination", () => {
  const root = mkdtempSync(join(tmpdir(), "subscription-withdrawal-index-"));
  const file = join(root, "state.db");
  let db = new Sqlite(file);
  try {
    // A pre-upgrade database with wide completed evidence and genuine pending work.
    db.exec("CREATE TABLE findings (id TEXT PRIMARY KEY, subscription_id TEXT NOT NULL, occurrence TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(subscription_id, occurrence))");
    const insert = db.prepare("INSERT INTO findings VALUES (?,?,?,?)");
    db.transaction(() => {
      for (let i = 149; i >= 0; i--) insert.run(`f${String(i).padStart(3, "0")}`, "subscription", String(i), JSON.stringify({
        id: `f${String(i).padStart(3, "0")}`, subscription_id: "subscription", occurrence: String(i),
        delivery: i % 2 ? "uncertain" : "accepted", withdraw_pending: true,
        receipt: { kind: "queue", queueId: `q${i}` }, evidence: "keep all evidence ".repeat(64),
        unknown_future_field: { value: i },
      }));
      for (const [i, flag] of [false, null, "1", 0, undefined].entries())
        insert.run(`not-${i}`, "subscription", `not-${i}`, JSON.stringify({ id: `not-${i}`, withdraw_pending: flag }));
    })();
    const before = db.prepare("SELECT * FROM findings ORDER BY id").all();
    const expectedFirst = rows(db), expectedSecond = rows(db, expectedFirst.at(-1)!.id);
    new Store(db as unknown as Database);
    assert.deepEqual(rows(db), expectedFirst);
    assert.deepEqual(rows(db, expectedFirst.at(-1)!.id), expectedSecond);
    assert.equal(expectedFirst.length, 100); assert.equal(expectedSecond.length, 50);
    assert.deepEqual(db.prepare("SELECT * FROM findings ORDER BY id").all(), before);
    db.close(); db = new Sqlite(file);
    new Store(db as unknown as Database);
    assert.deepEqual(rows(db), expectedFirst);
    assert.deepEqual(rows(db, "f099"), expectedSecond);
    // Clearing an obligation, marking a later one, and transaction rollback all
    // update the index without inventing delivery receipts or replaying effects.
    db.prepare("UPDATE findings SET body=json_set(body,'$.withdraw_pending',0) WHERE id='f000'").run();
    db.prepare("UPDATE findings SET body=json_set(body,'$.withdraw_pending',1) WHERE id='not-0'").run();
    assert.throws(() => db.transaction(() => {
      db.prepare("UPDATE findings SET body=json_remove(body,'$.withdraw_pending') WHERE id='f001'").run();
      throw Error("rollback");
    })(), /rollback/);
    const all = [...rows(db), ...rows(db, rows(db).at(-1)!.id)];
    assert.equal(all.length, 150);
    assert.ok(!all.some(row => row.id === "f000"));
    assert.ok(all.some(row => row.id === "f001"));
    assert.ok(all.some(row => row.id === "not-0"));
    assert.equal(new Set(all.map(row => row.id)).size, 150);
  } finally { db.close(); rmSync(root, { recursive: true, force: true }); }
});

test("an index-build lock fails honestly, preserves obligations, and permits a later open", () => {
  const root = mkdtempSync(join(tmpdir(), "subscription-withdrawal-lock-"));
  const file = join(root, "state.db");
  const holder = new Sqlite(file), opener = new Sqlite(file, { timeout: 1 });
  try {
    new Store(holder as unknown as Database);
    holder.exec("DROP INDEX finding_withdrawal");
    holder.prepare("INSERT INTO findings VALUES (?,?,?,?)").run("pending", "s", "o", JSON.stringify({
      id: "pending", withdraw_pending: true, delivery: "accepted", receipt: { queueId: "keep" },
    }));
    const before = holder.prepare("SELECT * FROM findings").all();
    holder.exec("BEGIN IMMEDIATE");
    assert.throws(() => new Store(opener as unknown as Database), /locked/);
    assert.deepEqual(holder.prepare("SELECT * FROM findings").all(), before);
    assert.equal(holder.prepare("SELECT name FROM sqlite_master WHERE name='finding_withdrawal'").get(), undefined);
    holder.exec("ROLLBACK");
    const reopened = new Store(opener as unknown as Database);
    assert.equal(reopened.withdrawals()[0]!.id, "pending");
    assert.deepEqual(opener.prepare("SELECT * FROM findings").all(), before);
    const plan = opener.prepare("EXPLAIN QUERY PLAN " + query).all("") as { detail: string }[];
    assert.ok(plan.some(row => /USING INDEX finding_withdrawal/.test(row.detail)));
  } finally { opener.close(); holder.close(); rmSync(root, { recursive: true, force: true }); }
});
