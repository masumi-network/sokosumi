import { randomUUID } from "node:crypto";
import { qualified } from "./catalog.js";

// One entry per user trigger of the moved database. A probe table lists the
// writes that fire its triggers and, for each trigger, the writes that fire
// it. Every write affects exactly one row, so a trigger fires once per listed
// write: the planned firing count is `fires.length`. Event, level and column
// list live in pg_trigger; a WHEN clause is satisfied by the values below and
// proven by PostgreSQL's own function-call count, never by reading the clause.

export interface Statement {
  text: string;
  values: unknown[];
}

export interface ProbeWrite {
  name: string;
  statement: Statement;
  // Deletes run after every other write, children first.
  phase?: "delete";
}

export interface ProbeTrigger {
  name: string;
  // Writes of this table that fire the trigger once each.
  fires: readonly string[];
  // A trigger whose function refuses these writes: the write must be refused
  // with the trigger enabled and accepted with it disabled.
  refuses?: readonly string[];
}

export interface TableProbe {
  schema: string;
  table: string;
  // Probe tables (`schema.table`) whose rows this one's writes read.
  needs: readonly string[];
  writes: ProbeWrite[];
  triggers: ProbeTrigger[];
}

export interface ProbeSet {
  // Parent rows every probe reads. Not counted, never probed themselves.
  world: Statement[];
  probes: TableProbe[];
}

class Raw {
  constructor(readonly text: string) {}
}
const raw = (text: string) => new Raw(text);

// Tagged template: values become binds, `raw` parts are identifiers.
function sql(strings: TemplateStringsArray, ...values: unknown[]): Statement {
  let text = strings[0];
  const binds: unknown[] = [];
  values.forEach((value, index) => {
    if (value instanceof Raw) text += value.text;
    else text += `$${binds.push(value)}`;
    text += strings[index + 1];
  });
  return { text, values: binds };
}

export const probeKey = (schema: string, table: string) => `${schema}.${table}`;

const networks = ["mainnet", "preprod"] as const;
const id = () => randomUUID();

export function writeProbes(): ProbeSet {
  const [u, o, o2, o3, w, w2, p, pb, pw2, t0] = Array.from({ length: 10 }, id);
  const world = [
    sql`INSERT INTO shared."user"(id, name, email, "emailVerified", "createdAt", "updatedAt")
        VALUES (${u}, 'Probe', ${`${u}@probe.invalid`}, false, now(), now())`,
    sql`INSERT INTO shared.organization(id, name, slug) VALUES (${o}, 'Probe', ${o})`,
    sql`INSERT INTO shared.organization(id, name, slug) VALUES (${o2}, 'Probe', ${o2})`,
    sql`INSERT INTO shared.organization(id, name, slug) VALUES (${o3}, 'Probe', ${o3})`,
    sql`INSERT INTO shared.workspace(id, "updatedAt", "userId") VALUES (${w}, now(), ${u})`,
    sql`INSERT INTO shared.workspace(id, "updatedAt", "organizationId") VALUES (${w2}, now(), ${o2})`,
    sql`INSERT INTO shared.project(id, "updatedAt", "workspaceId", name) VALUES (${p}, now(), ${w}, 'Probe')`,
    sql`INSERT INTO shared.project(id, "updatedAt", "workspaceId", name) VALUES (${pb}, now(), ${w}, 'Probe')`,
    sql`INSERT INTO shared.project(id, "updatedAt", "workspaceId", name) VALUES (${pw2}, now(), ${w2}, 'Probe')`,
    sql`INSERT INTO shared.task(id, "updatedAt", name, "workspaceId") VALUES (${t0}, now(), 'Probe', ${w})`,
  ];
  const probes: TableProbe[] = [];
  const probe = (
    schema: string,
    table: string,
    needs: string[],
    writes: ProbeWrite[],
    triggers: ProbeTrigger[],
  ) => probes.push({ schema, table, needs, writes, triggers });
  const write = (name: string, statement: Statement): ProbeWrite => ({
    name,
    statement,
  });
  const del = (statement: Statement): ProbeWrite => ({
    name: "delete",
    statement,
    phase: "delete",
  });
  const fire = (name: string, ...fires: string[]): ProbeTrigger => ({
    name,
    fires,
  });
  const all = ["insert", "update", "delete"];
  const touch = (table: string, key: string) =>
    sql`UPDATE ${raw(table)} SET "updatedAt" = clock_timestamp() WHERE id = ${key}`;
  const remove = (table: string, key: string) =>
    sql`DELETE FROM ${raw(table)} WHERE id = ${key}`;

  // --- shared: Workspace, Project, Task
  const ws = qualified("shared", "workspace");
  const [wsId, wsOrg] = [id(), id()];
  world.push(
    sql`INSERT INTO shared.organization(id, name, slug) VALUES (${wsOrg}, 'Probe', ${wsOrg})`,
  );
  probe(
    "shared",
    "workspace",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.workspace(id, "updatedAt", "organizationId") VALUES (${wsId}, now(), ${wsOrg})`,
      ),
      del(remove(ws, wsId)),
    ],
    [fire("calendar_workspace_outbox_erasure", "delete")],
  );

  const pr = qualified("shared", "project");
  const [prId, prIdentifier, prRenamed] = [
    id(),
    `P${id().replaceAll("-", "").slice(0, 5).toUpperCase()}`,
    `Q${id().replaceAll("-", "").slice(0, 5).toUpperCase()}`,
  ];
  probe(
    "shared",
    "project",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.project(id, "updatedAt", "workspaceId", name, identifier)
            VALUES (${prId}, now(), ${w}, 'Probe', ${prIdentifier})`,
      ),
      write(
        "rename_identifier",
        sql`UPDATE ${raw(pr)} SET identifier = ${prRenamed} WHERE id = ${prId}`,
      ),
      write(
        "rename",
        sql`UPDATE ${raw(pr)} SET name = 'Renamed' WHERE id = ${prId}`,
      ),
      del(remove(pr, prId)),
    ],
    [
      fire("calendar_project_delete_invalidation", "delete"),
      fire(
        "calendar_project_invalidation",
        "insert",
        "rename_identifier",
        "rename",
      ),
      fire("project_alias_old_identifier", "rename_identifier"),
      fire("project_set_identifier", "insert", "rename_identifier"),
    ],
  );

  const tk = qualified("shared", "task");
  const tkId = id();
  probe(
    "shared",
    "task",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.task(id, "updatedAt", name, "workspaceId", "projectId", number)
            VALUES (${tkId}, now(), 'Probe', ${w}, ${p}, 1)`,
      ),
      write(
        "update_text",
        sql`UPDATE ${raw(tk)} SET name = 'Renamed', description = 'Probe',
              "tagContentRevision" = "tagContentRevision" + 1 WHERE id = ${tkId}`,
      ),
      write(
        "move_project",
        sql`UPDATE ${raw(tk)} SET "projectId" = ${pb} WHERE id = ${tkId}`,
      ),
      write(
        "move_workspace",
        sql`UPDATE ${raw(tk)} SET "workspaceId" = ${w2}, "projectId" = ${pw2} WHERE id = ${tkId}`,
      ),
      del(remove(tk, tkId)),
    ],
    [
      fire(
        "calendar_task_invalidation",
        "insert",
        "update_text",
        "move_project",
        "move_workspace",
        "delete",
      ),
      fire("clear_moved_task_workspace_tags", "move_workspace"),
      fire(
        "history_task_sync",
        "insert",
        "update_text",
        "move_project",
        "move_workspace",
        "delete",
      ),
      fire("invalidate_task_workspace_tag_suggestions", "update_text"),
      fire("task_alias_old_number", "move_project", "move_workspace"),
      fire("task_assign_number", "insert", "move_project", "move_workspace"),
      fire(
        "task_project_workspace_placement",
        "insert",
        "move_project",
        "move_workspace",
      ),
      fire("task_subtask_follow_parent", "move_project", "move_workspace"),
      fire("task_subtask_guard", "insert", "move_project", "move_workspace"),
      fire("task_tag_revision", "insert", "update_text", "move_workspace"),
    ],
  );

  const te = qualified("shared", "taskEvent");
  const teId = id();
  probe(
    "shared",
    "taskEvent",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared."taskEvent"(id, "updatedAt", "taskId") VALUES (${teId}, now(), ${t0})`,
      ),
      write("update", touch(te, teId)),
      del(remove(te, teId)),
    ],
    [fire("history_task_event_sync", ...all)],
  );

  // --- shared: calendar sources
  const sc = qualified("shared", "task_schedule");
  const [scId, scEpoch] = [id(), id()];
  probe(
    "shared",
    "task_schedule",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.task_schedule(id, "updatedAt", "workspaceId", expr, timezone,
              "anchorAt", "ruleEffectiveFrom", name, "epochId")
            VALUES (${scId}, now(), ${w}, 'FREQ=DAILY', 'UTC', now(), now(), 'Probe', ${scEpoch})`,
      ),
      write("update", touch(sc, scId)),
      del(remove(sc, scId)),
    ],
    [fire("calendar_task_schedule_invalidation", "update")],
  );

  const sr = qualified("shared", "task_schedule_run");
  const srId = id();
  probe(
    "shared",
    "task_schedule_run",
    [probeKey("shared", "task_schedule")],
    [
      write(
        "insert",
        sql`INSERT INTO shared.task_schedule_run(id, "updatedAt", "epochId", "originalScheduledAt",
              "effectiveScheduledAt", state, "sourceWorkspaceId", "sourceType", timezone, "scheduleId")
            VALUES (${srId}, now(), ${scEpoch}, now(), now(), 'PLANNED', ${w}, 'WORKSPACE', 'UTC', ${scId})`,
      ),
      write("update", touch(sr, srId)),
      del(remove(sr, srId)),
    ],
    [fire("calendar_run_invalidation", ...all)],
  );

  const ct = qualified("shared", "contact");
  const ctId = id();
  probe(
    "shared",
    "contact",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.contact(id, "workspaceId", name, "updatedAt") VALUES (${ctId}, ${w}, 'Probe', now())`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(ct)} SET name = 'Renamed' WHERE id = ${ctId}`,
      ),
      del(remove(ct, ctId)),
    ],
    [
      fire("calendar_contact_invalidation", ...all),
      fire("contact_search_contact", "insert", "update"),
    ],
  );

  const cc = qualified("shared", "contact_channel");
  const ccId = id();
  probe(
    "shared",
    "contact_channel",
    [probeKey("shared", "contact")],
    [
      write(
        "insert",
        sql`INSERT INTO shared.contact_channel(id, "workspaceId", "contactId", type, value)
            VALUES (${ccId}, ${w}, ${ctId}, 'EMAIL', 'probe@probe.invalid')`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(cc)} SET value = 'renamed@probe.invalid' WHERE id = ${ccId}`,
      ),
      del(remove(cc, ccId)),
    ],
    [
      fire("contact_search_channel_insert", "insert"),
      fire("contact_search_channel_update", "update"),
      fire("contact_search_channel_delete", "delete"),
    ],
  );

  const ms = qualified("shared", "marketing_strategy");
  const [msId, msFile, msFileResource] = [id(), id(), id()];
  world.push(
    sql`INSERT INTO shared.file_resource(id, "updatedAt", "workspaceId", "sourceKind", "sourceScope",
          "sourceId", "displayName", "normalizedName")
        VALUES (${msFileResource}, now(), ${w}, 'DRIVE_UPLOAD', 'USER', ${u}, 'Probe', 'probe')`,
  );
  probe(
    "shared",
    "marketing_strategy",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.marketing_strategy(id, "updatedAt", "projectId", plan)
            VALUES (${msId}, now(), ${p}, '{}')`,
      ),
      write("update", touch(ms, msId)),
      del(remove(ms, msId)),
    ],
    [fire("calendar_marketing_strategy_invalidation", ...all)],
  );
  probe(
    "shared",
    "marketing_strategy_file",
    [probeKey("shared", "marketing_strategy")],
    [
      write(
        "insert",
        sql`INSERT INTO shared.marketing_strategy_file(id, "updatedAt", "marketingStrategyId", "entryId", "fileResourceId")
            VALUES (${msFile}, now(), ${msId}, 'probe', ${msFileResource})`,
      ),
      del(remove(qualified("shared", "marketing_strategy_file"), msFile)),
    ],
    [fire("calendar_marketing_strategy_file_invalidation", "insert", "delete")],
  );

  const sp = qualified("shared", "social_post");
  const spId = id();
  probe(
    "shared",
    "social_post",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.social_post(id, "updatedAt", "projectId", "workspaceId", provider, text, "creatorUserId")
            VALUES (${spId}, now(), ${p}, ${w}, 'probe', 'Probe', ${u})`,
      ),
      write("update", touch(sp, spId)),
      del(remove(sp, spId)),
    ],
    [
      fire("calendar_social_post_invalidation", ...all),
      fire("social_post_quote_before_delete", "delete"),
    ],
  );

  const ni = qualified("shared", "newsletter_issue");
  const [nlId, niId] = [id(), id()];
  world.push(
    sql`INSERT INTO shared.newsletter(id, "updatedAt", "projectId", "workspaceId", name, "senderName", "replyTo", "publicSlug")
        VALUES (${nlId}, now(), ${p}, ${w}, 'Probe', 'Probe', 'probe@probe.invalid', ${nlId})`,
  );
  probe(
    "shared",
    "newsletter_issue",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.newsletter_issue(id, "updatedAt", "newsletterId", "projectId", "workspaceId", subject, "publicSlug")
            VALUES (${niId}, now(), ${nlId}, ${p}, ${w}, 'Probe', ${niId})`,
      ),
      write("update", touch(ni, niId)),
      del(remove(ni, niId)),
    ],
    [fire("calendar_newsletter_issue_invalidation", ...all)],
  );

  // --- shared: Tags, Vendors, Members, Notifications
  const wl = qualified("shared", "workspace_label");
  const wlId = id();
  probe(
    "shared",
    "workspace_label",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.workspace_label(id, "updatedAt", "workspaceId", kind, "displayName", "normalizedName")
            VALUES (${wlId}, now(), ${w}, 'TAG', 'Probe', 'probe')`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(wl)} SET "normalizedName" = 'renamed' WHERE id = ${wlId}`,
      ),
    ],
    [fire("invalidate_changed_workspace_tag_offers", "update")],
  );

  const vg = qualified("shared", "vendor_grant");
  const [vId, vgId] = [id(), id()];
  world.push(
    sql`INSERT INTO shared.vendor(id, "updatedAt", name, slug) VALUES (${vId}, now(), 'Probe', ${vId})`,
  );
  probe(
    "shared",
    "vendor_grant",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.vendor_grant(id, "updatedAt", "vendorId", "workspaceId", permission)
            VALUES (${vgId}, now(), ${vId}, ${w}, 'workspace')`,
      ),
      del(remove(vg, vgId)),
    ],
    [fire("vendor_grant_delete_cancel_parked_tasks", "delete")],
  );

  const mb = qualified("shared", "member");
  const mbId = id();
  probe(
    "shared",
    "member",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.member(id, "userId", "organizationId") VALUES (${mbId}, ${u}, ${o})`,
      ),
      del(sql`DELETE FROM ${raw(mb)} WHERE id = ${mbId}`),
    ],
    [
      fire("calendar_access_cleanup_member_delete", "delete"),
      fire("calendar_membership_fence_member_insert", "insert"),
      fire("chat_room_hard_leave_on_organization_member_delete", "delete"),
      fire("chat_room_join_shared_soko_bot_rooms_on_member_insert", "insert"),
    ],
  );

  const nf = qualified("shared", "notification");
  const nfId = id();
  probe(
    "shared",
    "notification",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.notification(id, "userId", kind, "referenceId", "eventId", "messageKey", "messageParams")
            VALUES (${nfId}, ${u}, 'SYSTEM', 'probe', ${nfId}, 'probe', '{}')`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(nf)} SET "workspaceId" = ${w} WHERE id = ${nfId}`,
      ),
    ],
    [fire("notification_workspace_membership_scope", "insert", "update")],
  );

  // --- shared: Chat
  const cr = qualified("shared", "chat_room");
  const [crId, crInvite, crMember] = [id(), id(), id()];
  probe(
    "shared",
    "chat_room",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.chat_room(id, name, "updatedAt", "createdByUserId", "organizationId", slug, discoverability)
            VALUES (${crId}, 'Probe', now(), ${u}, ${o}, ${crId}, 'external')`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(cr)} SET discoverability = discoverability WHERE id = ${crId}`,
      ),
    ],
    [fire("chat_room_external_discoverability_guard", "update")],
  );
  const gi = qualified("shared", "chat_room_guest_invitation");
  probe(
    "shared",
    "chat_room_guest_invitation",
    [probeKey("shared", "chat_room")],
    [
      write(
        "insert",
        sql`INSERT INTO shared.chat_room_guest_invitation(id, "roomId", email, "inviterId", "expiresAt", "updatedAt")
            VALUES (${crInvite}, ${crId}, 'probe@probe.invalid', ${u}, now() + interval '1 day', now())`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(gi)} SET "roomId" = "roomId" WHERE id = ${crInvite}`,
      ),
    ],
    [fire("chat_room_guest_invitation_external_only", "insert", "update")],
  );
  const um = qualified("shared", "chat_room_user_member");
  probe(
    "shared",
    "chat_room_user_member",
    [probeKey("shared", "chat_room")],
    [
      write(
        "insert",
        sql`INSERT INTO shared.chat_room_user_member(id, "roomId", "userId") VALUES (${crMember}, ${crId}, ${u})`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(um)} SET access = access WHERE id = ${crMember}`,
      ),
    ],
    [fire("chat_room_user_member_guest_external_only", "insert", "update")],
  );

  // --- shared: Project images
  const pj = qualified("shared", "project_image_job");
  const [pjId, paId] = [id(), id()];
  probe(
    "shared",
    "project_image_job",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.project_image_job(id, "updatedAt", "projectId", "workspaceId", "requestedByUserId",
              kind, model, prompt, settings, "idempotencyKey")
            VALUES (${pjId}, now(), ${p}, ${w}, ${u}, 'GENERATE', 'probe', 'Probe', '{}', ${pjId})`,
      ),
      write(
        "charge",
        sql`UPDATE ${raw(pj)} SET "chargedCents" = coalesce("chargedCents", 0) + 1 WHERE id = ${pjId}`,
      ),
    ],
    [fire("history_project_image_job_charge_sync", "charge")],
  );
  const pa = qualified("shared", "project_image_asset");
  probe(
    "shared",
    "project_image_asset",
    [probeKey("shared", "project_image_job")],
    [
      write(
        "insert",
        sql`INSERT INTO shared.project_image_asset(id, "projectId", "workspaceId", "jobId", "rootId", version,
              model, prompt, settings, "blobPathname", "contentType", width, height, bytes, checksum)
            VALUES (${paId}, ${p}, ${w}, ${pjId}, ${paId}, 1, 'probe', 'Probe', '{}', ${paId}, 'image/png', 1, 1, 1, ${paId})`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(pa)} SET prompt = 'Renamed' WHERE id = ${paId}`,
      ),
      del(remove(pa, paId)),
    ],
    [fire("history_project_image_asset_sync", ...all)],
  );

  // --- shared: the one trigger that refuses every write it fires on
  const ba = qualified("shared", "soko_bot_admin_action");
  const baId = id();
  probe(
    "shared",
    "soko_bot_admin_action",
    [],
    [
      write(
        "insert",
        sql`INSERT INTO shared.soko_bot_admin_action(id, "operationId", status, "sokoBotId", "userId", "operatorId", action, reason)
            VALUES (${baId}, ${baId}, 'ATTEMPTED', ${baId}, ${u}, ${u}, 'probe', 'Probe')`,
      ),
      write(
        "update",
        sql`UPDATE ${raw(ba)} SET reason = 'Renamed' WHERE id = ${baId}`,
      ),
    ],
    [
      {
        name: "soko_bot_admin_action_append_only",
        fires: [],
        refuses: ["update"],
      },
    ],
  );

  // --- Mainnet and Preprod: the same tables in each Network
  for (const net of networks) {
    const q = (table: string) => qualified(net, table);
    const key = (table: string) => probeKey(net, table);
    const [pricing, agent, tx, cost, unit] = [id(), id(), id(), id(), id()];
    world.push(
      sql`INSERT INTO ${raw(q("AgentPricing"))}(id, "updatedAt", "pricingType") VALUES (${pricing}, now(), 'FREE')`,
      sql`INSERT INTO ${raw(q("Agent"))}(id, "updatedAt", "blockchainIdentifier", name, "lastUptimeCheck",
            "uptimeCount", "uptimeCheckCount", "pricingId", "isShown")
          VALUES (${agent}, now(), ${agent}, 'Probe', now(), 1, 1, ${pricing}, true)`,
    );
    probe(
      net,
      "Transaction",
      [],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(q("Transaction"))}(id, amount, "updatedAt") VALUES (${tx}, 1, now())`,
        ),
        write("update", touch(q("Transaction"), tx)),
        del(remove(q("Transaction"), tx)),
      ],
      [fire("history_transaction_sync", ...all)],
    );
    const [chargeEvent, chargeDebit] = [id(), id()];
    const charge = q("task_event_charge");
    world.push(
      sql`INSERT INTO shared."taskEvent"(id, "taskId", "updatedAt", network)
          VALUES (${chargeEvent}, ${t0}, now(), ${net})`,
      sql`INSERT INTO ${raw(q("Transaction"))}(id, amount, "updatedAt") VALUES (${chargeDebit}, -1, now())`,
    );
    probe(
      net,
      "task_event_charge",
      [],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(charge)}("taskEventId", network, "transactionId")
              VALUES (${chargeEvent}, ${net}, ${chargeDebit})`,
        ),
        write(
          "update",
          sql`UPDATE ${raw(charge)} SET "transactionId" = "transactionId" WHERE "taskEventId" = ${chargeEvent}`,
        ),
        del(
          sql`DELETE FROM ${raw(charge)} WHERE "taskEventId" = ${chargeEvent}`,
        ),
      ],
      [fire("history_task_event_charge_sync", ...all)],
    );
    probe(
      net,
      "CreditCost",
      [],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(q("CreditCost"))}(id, "updatedAt", unit, "centsPerUnit") VALUES (${cost}, now(), ${unit}, 1)`,
        ),
        write(
          "update",
          sql`UPDATE ${raw(q("CreditCost"))} SET unit = unit WHERE id = ${cost}`,
        ),
      ],
      [fire("credit_cost_unit_canonical_write_trg", "insert", "update")],
    );
    const [jobId, eventId, inputId, purchaseId] = [id(), id(), id(), id()];
    probe(
      net,
      "Job",
      [],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(q("Job"))}(id, "updatedAt", "agentId", "agentJobId", "jobType", "workspaceId", "projectId")
              VALUES (${jobId}, now(), ${agent}, ${jobId}, 'FREE', ${w}, ${p})`,
        ),
        write(
          "update",
          sql`UPDATE ${raw(q("Job"))} SET "projectId" = "projectId" WHERE id = ${jobId}`,
        ),
        del(remove(q("Job"), jobId)),
      ],
      [
        fire("history_job_sync", ...all),
        fire("job_project_workspace_placement", "insert", "update"),
      ],
    );
    probe(
      net,
      "jobEvent",
      [key("Job")],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(q("jobEvent"))}(id, "updatedAt", "jobId") VALUES (${eventId}, now(), ${jobId})`,
        ),
        write("update", touch(q("jobEvent"), eventId)),
        del(remove(q("jobEvent"), eventId)),
      ],
      [fire("history_job_event_sync", ...all)],
    );
    probe(
      net,
      "jobInput",
      [key("jobEvent")],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(q("jobInput"))}(id, "eventId", input, "updatedAt") VALUES (${inputId}, ${eventId}, '{}', now())`,
        ),
        write("update", touch(q("jobInput"), inputId)),
        del(remove(q("jobInput"), inputId)),
      ],
      [fire("history_job_input_sync", ...all)],
    );
    probe(
      net,
      "jobPurchase",
      [key("Job")],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(q("jobPurchase"))}(id, "jobId", "externalId", "updatedAt") VALUES (${purchaseId}, ${jobId}, ${purchaseId}, now())`,
        ),
        write("update", touch(q("jobPurchase"), purchaseId)),
        del(remove(q("jobPurchase"), purchaseId)),
      ],
      [fire("history_job_purchase_sync", ...all)],
    );
    const [payId, actionId, paymentTx] = [id(), id(), id()];
    const payment = q("task_x402_payment");
    world.push(
      sql`INSERT INTO ${raw(q("Transaction"))}(id, amount, "updatedAt") VALUES (${paymentTx}, 1, now())`,
    );
    probe(
      net,
      "task_x402_payment",
      [],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(payment)}(id, "updatedAt", "idempotencyKey", "caip2Network", asset, amount,
                "payTo", "taskId", "agentId", "transactionId")
              VALUES (${payId}, now(), ${payId}, 'eip155:1', '0xprobe', '1', '0xprobe', ${t0}, ${agent}, ${paymentTx})`,
        ),
        write(
          "update",
          sql`UPDATE ${raw(payment)} SET status = status, asset = asset WHERE id = ${payId}`,
        ),
      ],
      [
        fire("task_x402_payment_failure_outcome_trg", "insert", "update"),
        fire("task_x402_payment_replay_key_canonical_trg", "insert", "update"),
      ],
    );
    probe(
      net,
      "task_x402_payment_action",
      [key("task_x402_payment")],
      [
        write(
          "insert",
          sql`INSERT INTO ${raw(q("task_x402_payment_action"))}(id, "paymentId", action, "operatorId", reason, cents,
                amount, asset, "caip2Network", "taskId", "agentId", "chargedUserId")
              VALUES (${actionId}, ${payId}, 'probe', ${u}, 'Probe', 1, '1', '0xprobe', 'eip155:1', ${t0}, ${agent}, ${u})`,
        ),
        write(
          "update",
          sql`UPDATE ${raw(q("task_x402_payment_action"))} SET "paymentId" = "paymentId" WHERE id = ${actionId}`,
        ),
      ],
      [fire("task_x402_payment_action_snapshot_write_trg", "insert", "update")],
    );
  }
  return { world, probes };
}
