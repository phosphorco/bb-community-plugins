import test from "node:test";
import assert from "node:assert/strict";
import {
  createFakePluginHost,
  makeThreadResponse,
  makePluginAgentConfigurationContext,
} from "@get-bb/plugin-sdk/testing";
import plugin from "../server.ts";
import { collectorPolicy } from "../collector.ts";

test("real SDK registration and provider tool discovery separate entry and observer tools", async () => {
  const host = createFakePluginHost({ pluginId: "bb-subscribe-to-anything" });
  plugin(host.bb);
  const ordinary = await host.harness.resolveAgentConfiguration(
    makePluginAgentConfigurationContext(),
  );
  assert.deepEqual(ordinary.tools.map((t) => t.name).sort(), [
    "subscription_cancel",
    "subscription_changes",
    "subscription_inspect",
    "subscription_until",
  ]);
  for (const [mode, kind] of [["until", "after"], ["changes", "interval"]]) {
    const tool = ordinary.tools.find((t) => t.name === `subscription_${mode}`)!;
    const schema = tool.inputSchema as {
      required?: string[];
      properties: {
        trigger: { oneOf: { properties: { kind: { const: string } } }[] };
        delivery: { enum: string[] };
      };
    };
    const choices = schema.properties.trigger.oneOf;
    assert.deepEqual(choices.map((c) => c.properties.kind.const), [kind, "idle"]);
    assert.equal("repeat" in choices[1]!.properties, mode === "changes");
    assert.deepEqual(schema.properties.delivery.enum, ["queue", "steer"]);
    assert.ok(!schema.required?.includes("delivery"));
  }
  const observer = await host.harness.resolveAgentConfiguration(
    makePluginAgentConfigurationContext({
      origin: { pluginId: "bb-subscribe-to-anything", kind: null },
    }),
  );
  assert.ok(observer.tools.some((t) => t.name === "subscription_install"));
  assert.ok(!observer.tools.some((t) => t.name === "subscription_until"));
  const denied = await host.harness.callAgentTool("subscription_install", {
    script: "true",
    interpretation: "x",
    coverage: "x",
    evaluation: { kind: "json_equals", path: [], value: true },
  });
  assert.ok(typeof denied !== "string");
  assert.equal(denied.isError, true);
  await host.harness.dispose();
});
test("registered watches validate before creation and deliver expiry to their owner", async (t) => {
  const { Store } = await import("../store.ts");
  const host = createFakePluginHost({ pluginId: "bb-subscribe-to-anything" });
  t.after(() => host.harness.dispose());
  const sent: string[] = [];
  host.harness.inspection.sdk.stub("threads.get", async () =>
    makeThreadResponse({ id: "thread-test", projectId: "project-test", lifecycleOwnerThreadId: null }));
  host.harness.inspection.sdk.stub("threads.send", async ({ threadId, mode }) => {
    sent.push(`${threadId} ${mode}`);
    return {};
  });
  plugin(host.bb);
  const store = new Store(host.bb.storage.database());
  const call = async (name: string, input: object) => {
    const result = await host.harness.callAgentTool(`subscription_${name}`, input);
    assert.ok(typeof result !== "string" && !result.isError);
    return JSON.parse((result.content[0] as { text: string }).text);
  };
  const watch = { subject: "PR", notify_when: "review", required_evidence: "author" };
  for (const extra of [{ message: "wake" }, { trigger: { kind: "interval" } }])
    await assert.rejects(call("until", { ...watch, ...extra }), /Remove trigger and message/);
  await assert.rejects(call("until", { ...watch, timeout_minutes: 0 }), /^(?!.*Remove trigger).*timeout_minutes/);
  await assert.rejects(call("changes", { ...watch, delivery: "invalid" }), /delivery/);
  await assert.rejects(call("until", { subject: "PR" }), /notify_when.*required_evidence/);
  await assert.rejects(call("until", { trigger: { kind: "interval", seconds: 1 }, message: "wake" }), /trigger.kind/);
  await assert.rejects(call("changes", { trigger: { kind: "after", seconds: 1 }, message: "wake" }), /trigger.kind/);
  const idle = { kind: "idle", seconds: 1, thread: "thread-test", repeat: "during_idle" };
  await assert.rejects(call("until", { trigger: idle, message: "wake" }), /repeat/);
  assert.equal(store.active().length, 0);

  for (const [mode, extra, minutes] of [
    ["until", {}, 240], ["changes", { delivery: "steer" }, null],
  ] as const) {
    const receipt = await call(mode, { ...watch, ...extra });
    assert.equal(receipt.status, "accepted");
    const id = receipt.subscription_id;
    const row = await call("inspect", { subscription_id: id });
    assert.equal(row.expires_at, minutes === null ? null : row.created_at + minutes * 60000);
    store.save({ ...store.get(id), expires_at: 1 });
  }
  const service = host.harness.runService("subscription-supervisor");
  try {
    for (let i = 0; i < 100 && sent.length < 2; i++)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(sent.sort(), ["thread-test queue-if-active", "thread-test steer-if-active"]);
  } finally {
    service.controller.abort();
    await service.done;
  }
});

test("native timer accepted through SDK tool then inspected and cancelled", async () => {
  const host = createFakePluginHost({
    pluginId: "bb-subscribe-to-anything",
    sdk: {
      threads: {
        get: async () =>
          makeThreadResponse({ id: "thread-test", projectId: "project-test" }),
      },
    },
  });
  plugin(host.bb);
  const accepted = await host.harness.callAgentTool("subscription_until", {
    trigger: { kind: "after", seconds: 600 },
    message: "wake",
  });
  assert.ok(typeof accepted !== "string");
  assert.notEqual(accepted.isError, true);
  const receipt = JSON.parse((accepted.content[0] as { text: string }).text);
  assert.equal(receipt.status, "accepted");
  assert.ok(receipt.subscription_id);
  assert.equal(receipt.observer_thread_id, undefined);
  const inspected = await host.harness.callAgentTool("subscription_inspect", {
    subscription_id: receipt.subscription_id,
  });
  assert.ok(typeof inspected !== "string");
  assert.notEqual(inspected.isError, true);
  const cancelled = await host.harness.callAgentTool("subscription_cancel", {
    subscription_id: receipt.subscription_id,
  });
  assert.ok(typeof cancelled !== "string");
  assert.notEqual(cancelled.isError, true);
  const reloaded = await host.harness.reload(plugin);
  const after = await reloaded.harness.callAgentTool("subscription_inspect", {
    subscription_id: receipt.subscription_id,
  });
  assert.ok(typeof after !== "string");
  assert.match((after.content[0] as { text: string }).text, /cancelled/);
  await reloaded.harness.dispose();
});

test("observer spawn and collector issuance retain the parent's environment and exact permission mode", async () => {
  const { Store } = await import("../store.ts");
  const host = createFakePluginHost({ pluginId: "bb-subscribe-to-anything" });
  let ownerEnvironment: string | null = "parent-environment", observerEnvironment = "parent-environment";
  let ownerMode = "accept-edits", observerMode = "accept-edits";
  let spawnArgs: any;
  host.harness.inspection.sdk.stub("threads.get", async (...args: any[]) => {
    const observer = args[0].threadId === "observer";
    return makeThreadResponse({ id: observer ? "observer" : "thread-test", projectId: "project-test",
      environmentId: observer ? observerEnvironment : ownerEnvironment, providerId: "provider-parent",
      lifecycleOwnerThreadId: observer ? "thread-test" : null,
      parentThreadId: null, originPluginId: observer ? "bb-subscribe-to-anything" : null });
  });
  host.harness.inspection.sdk.stub("threads.defaultExecutionOptions", async (...args: any[]) => ({ model: "parent-model", permissionMode: args[0].threadId === "observer" ? observerMode : ownerMode }));
  host.harness.inspection.sdk.stub("environments.get", async () => ({ id: "parent-environment", hostId: "parent-host" }));
  host.harness.inspection.sdk.stub("threads.spawn", async (...args: any[]) => {
    spawnArgs = args[0];
    return makeThreadResponse({ id: "observer", projectId: "project-test", environmentId: "parent-environment", lifecycleOwnerThreadId: "thread-test", parentThreadId: null, originPluginId: "bb-subscribe-to-anything" });
  });
  plugin(host.bb);
  const store = new Store(host.bb.storage.database());
  await host.harness.callAgentTool("subscription_until", { subject: "private target", notify_when: "ready", required_evidence: "flag", timeout_minutes: 10 });
  const service = host.harness.runService("subscription-supervisor");
  for (let i = 0; i < 100 && !store.owned("thread-test")[0]?.observer; i++) await new Promise(resolve => setTimeout(resolve, 5));
  service.controller.abort(); await service.done;
  assert.deepEqual(spawnArgs.environment, { type: "reuse", environmentId: "parent-environment" });
  assert.equal(spawnArgs.permissionMode, "accept-edits"); assert.equal(spawnArgs.providerId, "provider-parent");
  assert.equal(spawnArgs.lifecycleOwnerThreadId, "thread-test"); assert.equal(spawnArgs.visibility, "hidden");
  assert.match(spawnArgs.prompt, /normal provider shell tool/); assert.match(spawnArgs.prompt, /original purpose and required evidence/);
  assert.match(spawnArgs.prompt, /short yield.*retained session handle/);
  assert.match(spawnArgs.prompt, /Never use nohup-and-exit/);
  assert.match(spawnArgs.prompt, /shell exit code zero or printed background PID alone/);
  const installed = await host.harness.callAgentTool("subscription_install", {
    script: 'printf true >> "$SUB_OUTPUT"', interpretation: "flag", coverage: "snapshot", evaluation: { kind: "json_equals", path: [], value: true },
  }, { threadId: "observer" });
  assert.ok(typeof installed !== "string" && !installed.isError);
  const r = store.owned("thread-test")[0]!;
  assert.deepEqual(r.collector!.authority, { environment: "parent-environment", host: "parent-host", observer: "observer", permission_mode: "accept-edits" });
  const receipt = JSON.parse((installed.content[0] as {text: string}).text);
  const launch = receipt.collector_command;
  assert.match(receipt.next_step, /Keep the owning shell\/session alive/);
  assert.match(receipt.next_step, /Never nohup-and-exit/);
  assert.match(launch, /bb subscribe collector-source/); assert.ok(!launch.includes(r.collector!.token));
  const context = await host.harness.callAgentTool("subscription_observer_context", {}, { threadId: "observer" });
  assert.ok(!JSON.stringify(context).includes(r.collector!.token));
  const source = () => host.harness.runCli(["collector-source", r.id, String(r.generation)], { threadId: "observer", projectId: r.project });
  assert.equal((await source()).exitCode, 0);
  observerEnvironment = "server-host-unrelated"; assert.equal((await source()).exitCode, 1);
  observerEnvironment = "parent-environment"; observerMode = "full"; assert.equal((await source()).exitCode, 1);
  const deniedPoll=await host.harness.runCli(["collector-poll",r.id,r.collector!.token,"worker"],{threadId:"observer",projectId:r.project});
  assert.equal(deniedPoll.exitCode,1);const refusal=JSON.parse(deniedPoll.stdout!);assert.equal(refusal.collectorFailure.refused,true);assert.match(deniedPoll.stderr!,/permission mode/);assert(!JSON.stringify(deniedPoll).includes(r.collector!.token));
  observerMode = "accept-edits"; ownerMode = "auto"; assert.equal((await source()).exitCode, 1);
  ownerMode = "accept-edits"; ownerEnvironment = null; assert.equal((await source()).exitCode, 1);
  ownerEnvironment="parent-environment";
  const report={version:1,worker:"worker",generation:r.generation,sequence:0,taskId:null,transport:"cli",phase:"stopped",startedAt:1,at:2,lastGoodAt:1,policy:collectorPolicy,events:[],stop:{reason:"signal",operation:"worker",failure:false,signal:"SIGTERM"}};
  const stopped=await host.harness.runCli(["collector-stopped",r.id,r.collector!.token,"worker",Buffer.from(JSON.stringify(report)).toString("base64")],{threadId:"observer",projectId:r.project});
  assert.equal(stopped.exitCode,0,stopped.stderr);
  // Seed the ordinary review state, then exercise the actual registered replacement path.
  const reviewing=store.get(r.id);reviewing.state="reviewing";store.save(reviewing);
  const replacement=await host.harness.callAgentTool("subscription_install",{script:'printf false >> "$SUB_OUTPUT"',interpretation:"replacement",coverage:"snapshot",evaluation:{kind:"json_equals",path:[],value:true}},{threadId:"observer"});
  assert.ok(typeof replacement!=="string"&&!replacement.isError);
  const replaced=store.get(r.id);assert.notEqual(replaced.collector!.token,r.collector!.token);
  assert.equal(replaced.collector_reports?.[0]?.stop?.reason,"signal");assert.equal(replaced.collector_reports?.[0]?.stop?.signal,"SIGTERM");
  assert.equal(replaced.collector_reports?.[0]?.generation,r.generation);
  await host.harness.dispose();
});
