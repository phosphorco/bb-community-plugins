import { z } from "zod";

const text = z.string().trim().min(1).max(12000);
const seconds = z.number().int().min(1).max(31_536_000);
export const DEFAULT_UNTIL_MINUTES = 240;
const options = {
  timeout_minutes: z.number().positive().max(525600).optional(),
  delivery: z.enum(["queue", "steer"]).default("queue"),
};
const idle = z.strictObject({
  kind: z.literal("idle"),
  seconds,
  thread: text,
  activity: z.literal("visible_input").default("visible_input"),
  max_wait_seconds: seconds.optional(),
});
const triggers = {
  until: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("after"), seconds }),
    idle,
  ]),
  changes: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("interval"), seconds }),
    idle.extend({
      repeat: z.enum(["per_idle_episode", "during_idle"]).default("per_idle_episode"),
    }),
  ]),
};
export type Mode = keyof typeof triggers;

function requestSchema(mode: Mode) {
  const observation = z.strictObject({
    subject: text, notify_when: text, required_evidence: text, ...options,
  });
  const timer = z.strictObject({ trigger: triggers[mode], message: text, ...options });

  // Providers require an object root. Report mixed forms even if a nested field fails.
  return z.strictObject({ ...observation.shape, ...timer.shape }).partial()
    .refine(
      (v) => !("trigger" in v || "message" in v) ||
        !("subject" in v || "notify_when" in v || "required_evidence" in v),
      { when: ({ value }) => typeof value === "object" && value !== null,
        message: "Remove trigger and message for observations. The observer schedules checks automatically." },
    )
    .transform((v, ctx) => {
      const form = "trigger" in v || "message" in v ? timer : observation;
      const parsed = form.safeParse(v);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) ctx.addIssue({ ...issue });
        return z.NEVER;
      }
      const request = parsed.data;
      if (mode === "until" && "subject" in request)
        request.timeout_minutes ??= DEFAULT_UNTIL_MINUTES;
      return request;
    });
}
export const requests = { until: requestSchema("until"), changes: requestSchema("changes") };
export type Request = z.infer<(typeof requests)[Mode]>;
export const recipeSchema = z
  .object({
    script: z.string().min(1).max(32000),
    parameters: z
      .record(
        z
          .string()
          .regex(/^[A-Z][A-Z0-9_]*$/)
          .refine((k) => !/^(SUB_|BASH|ENV$|PATH$|HOME$|LD_)/.test(k)),
        z.string().max(8000),
      )
      .default({}),
    interpretation: text,
    coverage: text,
    interval_seconds: z.number().int().min(30).max(86400).default(300),
    timeout_seconds: z.number().int().min(1).max(120).default(30),
    history_count: z.number().int().min(0).max(4).default(1),
    evaluation: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("json_equals"),
          path: z.array(z.string()).max(16),
          value: z.union([z.string(), z.number(), z.boolean(), z.null()]),
        })
        .strict(),
      z
        .object({
          kind: z.literal("json_changes"),
          path: z.array(z.string()).max(16),
        })
        .strict(),
      z.object({ kind: z.literal("semantic") }).strict(),
    ]),
  })
  .strict();
export type Recipe = z.infer<typeof recipeSchema>;
export type Run = {
  id: string;
  generation: number;
  started_at: number;
  ended_at: number;
  duration_ms: number;
  output: string;
  stdout: string;
  stderr: string;
  exit_code: number | null;
  problem?: string;
  classification?: string;
  provenance?: { environment: string; host: string; observer: string; permission_mode: string };
};
export const collectorStatusSchema = z.object({
  version:z.literal(1), worker:z.string().min(1).max(200), generation:z.number().int(), sequence:z.number().int().nonnegative(),
  taskId:z.string().max(200).nullable(), transport:z.string().max(40), phase:z.string().max(80),
  startedAt:z.number().finite(), at:z.number().finite(), lastGoodAt:z.number().finite(),
  policy:z.object({pollMs:z.number(),requestMs:z.number(),stopMs:z.number(),transportGraceMs:z.number(),resultAckMs:z.number(),heartbeatMs:z.number(),collectionGraceMs:z.number()}).strict(),
  eventsOmitted:z.number().int().nonnegative().optional(),
  events:z.array(z.object({at:z.number().finite(),operation:z.string().max(80),branch:z.string().max(100),elapsedMs:z.number().nonnegative().optional(),error:z.unknown().optional()}).strict()).max(8),
  stop:z.object({reason:z.string().max(120),operation:z.string().max(80),failure:z.boolean(),signal:z.string().max(20).optional(),error:z.unknown().optional()}).strict().optional(),
}).strict();
export type CollectorStatus = z.infer<typeof collectorStatusSchema>;
export type Collector = {
  token: string;
  generation: number;
  authority: NonNullable<Run["provenance"]>;
  worker?: string;
  heartbeat?: number;
  stopped_at?: number;
  status?: CollectorStatus;
  sequence?: number;
  task?: { id: string; sequence?: number; claimed?: string; result?: Run };
};
export type State =
  | "preparing"
  | "watching"
  | "running"
  | "reviewing"
  | "uncertain"
  | "fulfilled"
  | "failed"
  | "expired"
  | "cancelled";
export const terminal = (s: State) =>
  ["fulfilled", "failed", "expired", "cancelled"].includes(s);
export type Record = {
  id: string;
  owner: string;
  project: string;
  environment: string | null;
  mode: Mode;
  request: Request;
  state: State;
  created_at: number;
  expires_at: number | null;
  next_at: number;
  generation: number;
  notifications_cancelled?: boolean;
  stop_pending?: boolean;
  observer?: string;
  launch?: "intent" | "confirmed";
  review_due?: number;
  review_wake?: "pending" | "sending" | "accepted" | "uncertain";
  problem?: string;
  recipe?: Recipe;
  collector?: Collector;
  collector_reports?: CollectorStatus[];
  report_blocked?: boolean;
  revisions: Recipe[];
  runs: Run[];
  baseline?: string;
  last_change_at?: number;
  checks: number;
  observer_turns: number;
  repairs: number;
  activity_seq?: number;
  idle_anchor: number;
  idle_fired: boolean;
  max_anchor: number;
};
export type Finding = {
  id: string;
  subscription_id: string;
  owner: string;
  occurrence: string;
  created_at: number;
  outcome: string;
  summary: string;
  evidence: string;
  delivery: "pending" | "sending" | "accepted" | "uncertain" | "cancelled";
  withdraw_pending?: boolean;
  receipt?: unknown;
  problem?: string;
};
export function publicRecord(r: Record, debug = false) {
  const { observer, launch, review_wake, recipe, revisions, collector, collector_reports, ...visible } = r;
  return {
    ...visible,
    runs: r.runs
      .slice(-5)
      .map(({ stdout, stderr, ...run }) =>
        debug
          ? { ...run, stdout, stderr }
          : { ...run, provenance: run.provenance ? { ...run.provenance, observer: undefined } : undefined, output: run.output.slice(0, 4000) },
      ),
    collector_health: collector ? { stopped_at:collector.stopped_at??null, transport:collector.status?.transport??"unreported", phase:collector.status?.phase??"unreported", last_mailbox_response_at:collector.status?.lastGoodAt??null, stop:collector.status?.stop?{reason:collector.status.stop.reason,operation:collector.status.stop.operation,failure:collector.status.stop.failure,...(collector.status.stop.signal?{signal:collector.status.stop.signal}:{})}:null } : null,
    interpretation: recipe?.interpretation,
    coverage: recipe?.coverage,
    ...(debug
      ? {
          debug: {
            observer_thread_id: observer,
            launch,
            review_wake,
            recipe,
            revisions,
            ...(collector_reports?{collector_reports}:{}),
            collector: collector ? { ...collector, token: undefined, task: collector.task ? { id: collector.task.id, sealed: !!collector.task.result } : undefined } : undefined,
          },
        }
      : {}),
  };
}

export function subscriptionSummary(r: Record) {
  return {
    subscription_id: r.id,
    state: r.state,
    mode: r.mode,
    subject:
      "subject" in r.request ? r.request.subject : r.request.trigger.kind,
    next_at: r.next_at,
    expires_at: r.expires_at,
    checks: r.checks,
    problem: r.problem?.slice(0, 1000),
  };
}
