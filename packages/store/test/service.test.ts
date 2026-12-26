import { describe, expect, it } from "vitest";
import type { HttpError } from "@annotatie/core";
import type { ServiceOptions } from "../src/service.js";
import { mcpPrincipal } from "../src/tokens.js";
import { agentOf, freshService, page, person, widgetUser } from "./helpers.js";

async function setup(opts: Partial<ServiceOptions> = {}) {
  const svc = await freshService(opts);
  const owner = await person(svc);
  const site = await svc.createSite(owner, { name: "Acme Shop", origins: ["https://shop.example.com"] });
  const user = widgetUser(site.id);
  const report = await svc.createReport(user, { body: "The total is wrong", page, anchor: { selector: "#total" } });
  return { svc, owner, site, user, report };
}

type Write = { Key: { pk: string; sk: string }; ConditionExpression?: string };
type Sent = {
  constructor: { name: string };
  input: {
    Key?: { pk: string; sk: string };
    Item?: { sk: string };
    TransactItems?: Array<{ Update?: Write; Delete?: Write }>;
    ExpressionAttributeValues?: Record<string, unknown>;
    ConsistentRead?: boolean;
  };
};

/** Runs `before` ahead of every database command, so a test can watch the commands or hold one back. */
function beforeSend(svc: Awaited<ReturnType<typeof freshService>>, before: (c: Sent) => unknown) {
  const send = svc.db.doc.send.bind(svc.db.doc) as (c: unknown) => Promise<unknown>;
  svc.db.doc.send = (async (c: Sent) => {
    await before(c);
    return send(c);
  }) as unknown as typeof svc.db.doc.send;
}

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return (e as HttpError).code;
  }
  return "ok";
};

describe("the approval gate end to end", () => {
  it("an agent's user-visible reply is a draft the site user can't see", async () => {
    const { svc, owner, site, user, report } = await setup();
    const draft = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "We are on it", visibility: "user" });
    expect(draft.state).toBe("draft");
    const seen = await svc.getItem(user, site.id, report.id);
    expect(seen.messages.map((m) => m.body)).toEqual(["The total is wrong"]);
    const team = await svc.getItem(owner, site.id, report.id);
    expect(team.messages).toHaveLength(2);
    expect(team.item.counts.drafts).toBe(1);
  });

  it("an agent can never approve, reject or undo", async () => {
    const { svc, owner, site, report } = await setup();
    const agent = agentOf(owner);
    const draft = await svc.postMessage(agent, site.id, report.id, { body: "Hi", visibility: "user" });
    expect(await code(svc.approve(agent, site.id, report.id, draft.id))).toBe("forbidden");
    expect(await code(svc.reject(agent, site.id, report.id, draft.id, { reason: "x" }))).toBe("forbidden");
    expect(await code(svc.undo(agent, site.id, report.id, draft.id))).toBe("forbidden");
    expect(await code(svc.approve(widgetUser(site.id), site.id, report.id, draft.id))).toBe("forbidden");
  });

  it("approve holds the message 10 s, undo returns it to draft, then it is sent", async () => {
    let now = new Date("2026-11-06T12:00:00Z");
    const { svc, owner, site, user, report } = await setup({ now: () => now });
    const draft = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed now", visibility: "user" });
    const approved = await svc.approve(owner, site.id, report.id, draft.id, { body: "Fixed now, thanks!" });
    expect(approved.state).toBe("published");
    expect(approved.releaseAt).toBe("2026-11-06T12:00:10.000Z");
    expect(approved.body).toBe("Fixed now, thanks!");
    expect((await svc.getItem(user, site.id, report.id)).messages).toHaveLength(1);

    now = new Date("2026-11-06T12:00:05Z");
    const undone = await svc.undo(owner, site.id, report.id, draft.id);
    expect(undone.state).toBe("draft");
    expect(undone.body).toBe("Fixed now");

    await svc.approve(owner, site.id, report.id, draft.id);
    now = new Date("2026-11-06T12:00:16Z");
    expect(await code(svc.undo(owner, site.id, report.id, draft.id))).toBe("too_late");
    const seen = await svc.getItem(user, site.id, report.id);
    expect(seen.messages.map((m) => m.body)).toEqual(["The total is wrong", "Fixed now"]);
    expect(seen.messages[1]!.via).toBeUndefined();
    expect(seen.item.status).toBe("answered");
  });

  it("reject keeps the draft as an internal note with the reason", async () => {
    const { svc, owner, site, user, report } = await setup();
    const draft = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Meh", visibility: "user" });
    const r = await svc.reject(owner, site.id, report.id, draft.id, { reason: "Too curt" });
    expect(r.state).toBe("rejected");
    expect(r.rejectedReason).toBe("Too curt");
    expect(await code(svc.approve(owner, site.id, report.id, draft.id))).toBe("not_a_draft");
    expect((await svc.getItem(user, site.id, report.id)).messages).toHaveLength(1);
  });

  it("auto-approve on: agent replies are published at once and marked", async () => {
    const { svc, owner, site, user, report } = await setup();
    await svc.setAutoApprove(owner, site.id, { on: true });
    const m = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Done", visibility: "user" });
    expect(m.state).toBe("published");
    expect(m.autoApproved).toBe(true);
    expect((await svc.getItem(user, site.id, report.id)).messages).toHaveLength(2);
  });

  it("the kill switch forces drafts and refuses turning auto-approve on", async () => {
    const { svc, owner, site, report } = await setup({ autoApproveAllowed: false });
    expect(await code(svc.setAutoApprove(owner, site.id, { on: true }))).toBe("auto_approve_disabled");
    const m = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Done", visibility: "user" });
    expect(m.state).toBe("draft");
  });

  it("only owners change auto-approve, and each change is logged", async () => {
    const { svc, owner, site } = await setup();
    const member = await person(svc, "Ana Lopez");
    await svc.addMember(site.id, member.userId, "member");
    expect(await code(svc.setAutoApprove(member, site.id, { on: true }))).toBe("forbidden");
    await svc.setAutoApprove(owner, site.id, { on: true });
    await svc.setAutoApprove(owner, site.id, { on: false });
    const log = await svc.listLog(owner, site.id);
    expect(log.filter((e) => e.type === "site.auto_approve").map((e) => e.detail?.on)).toEqual([false, true]);
  });
});

describe("isolation (negative tests)", () => {
  it("a site user never sees internal notes, drafts or rejected messages", async () => {
    const { svc, owner, site, user, report } = await setup();
    await svc.postMessage(owner, site.id, report.id, { body: "internal", visibility: "internal" });
    const d = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "draft", visibility: "user" });
    await svc.postMessage(agentOf(owner), site.id, report.id, { body: "draft2", visibility: "user" });
    await svc.reject(owner, site.id, report.id, d.id, { reason: "no" });
    const seen = await svc.getItem(user, site.id, report.id);
    expect(seen.messages.map((m) => m.body)).toEqual(["The total is wrong"]);
    expect(JSON.stringify(seen)).not.toMatch(/"internal"|"draft"|"rejected"|Claude Code/);
  });

  it("a site user can't write internal notes and sees no conversations", async () => {
    const { svc, owner, site, user, report } = await setup();
    const m = await svc.postMessage(user, site.id, report.id, { body: "x", visibility: "internal" });
    expect(m.visibility).toBe("user");
    const conv = await svc.createItem(owner, site.id, { kind: "conversation", title: "Plan", body: "secret" });
    expect(await code(svc.getItem(user, site.id, conv.id))).toBe("not_found");
    expect((await svc.listItems(user, site.id)).map((i) => i.kind)).toEqual(["report"]);
  });

  it("nobody reads another site's anything", async () => {
    const { svc, owner, site, report } = await setup();
    const other = await person(svc, "Kim Other");
    const otherSite = await svc.createSite(other, { name: "Other", origins: [] });
    const otherUser = widgetUser(otherSite.id);
    expect(await code(svc.getItem(otherUser, site.id, report.id))).toBe("not_found");
    expect(await code(svc.getItem(otherUser, otherSite.id, report.id))).toBe("not_found");
    expect(await code(svc.getItem(other, site.id, report.id))).toBe("not_found");
    expect(await code(svc.listItems(agentOf(other), site.id))).toBe("not_found");
    expect(await code(svc.postMessage(agentOf(owner, undefined, [otherSite.id]), site.id, report.id, { body: "x", visibility: "internal" }))).toBe("not_found");
  });

  it("agents need the right scope", async () => {
    const { svc, owner, site, report } = await setup();
    const readOnly = agentOf(owner, ["read"]);
    expect(await code(svc.postMessage(readOnly, site.id, report.id, { body: "x", visibility: "internal" }))).toBe("insufficient_scope");
    const noUser = agentOf(owner, ["read", "reply"]);
    expect(await code(svc.postMessage(noUser, site.id, report.id, { body: "x", visibility: "user" }))).toBe("insufficient_scope");
    expect((await svc.postMessage(noUser, site.id, report.id, { body: "x", visibility: "internal" })).state).toBe("published");
    expect(await code(svc.captureFor(readOnly, site.id, report.id, "page"))).toBe("insufficient_scope");
  });

  it("viewers can read but not write", async () => {
    const { svc, site, report } = await setup();
    const viewer = await person(svc, "Vee Viewer");
    await svc.addMember(site.id, viewer.userId, "viewer");
    expect((await svc.getItem(viewer, site.id, report.id)).messages).toHaveLength(1);
    expect(await code(svc.postMessage(viewer, site.id, report.id, { body: "x", visibility: "internal" }))).toBe("forbidden");
  });
});

describe("questions, decisions and changes", () => {
  it("an agent asks, a person answers, get_changes reports it", async () => {
    let now = new Date("2026-11-06T12:00:00Z");
    const { svc, owner, site } = await setup({ now: () => now });
    const agent = agentOf(owner);
    now = new Date("2026-11-06T12:01:00Z");
    const start = await svc.changes(agent);
    const q = await svc.createItem(
      agent,
      site.id,
      { kind: "decision", decision: { question: "Which colour?", options: [{ label: "A", text: "Blue" }, { label: "B", text: "Green" }], blocking: true } },
      { asker: { name: "builder-2", session: "TEST-PC" } },
    );
    expect(q.decision?.asker?.name).toBe("builder-2");
    expect(await code(svc.answer(owner, site.id, q.id, { option: "C" }))).toBe("invalid_request");
    now = new Date("2026-11-06T12:01:01Z");
    const a = await svc.answer(owner, site.id, q.id, { option: "B", text: "Green fits" });
    expect(a.decision?.answer?.option).toBe("B");
    expect(await svc.changes(agent, start.cursor)).toEqual({ events: [], cursor: start.cursor }); // too new to be sure of
    now = new Date("2026-11-06T12:01:22Z");
    const ch = await svc.changes(agent, start.cursor);
    expect(ch.events.map((e) => e.type)).toEqual(["question.asked", "question.answered"]);
    expect((await svc.changes(agent, ch.cursor)).events).toHaveLength(0);
    expect(await svc.decisions(agent, { questionsOnly: true, status: "answered" })).toHaveLength(1);
  });

  it("a report that arrives on a site already read is given next time, however new the others are", async () => {
    let now = new Date("2026-11-06T12:00:00Z");
    const { svc, owner, site } = await setup({ now: () => now });
    const other = await svc.createSite(owner, { name: "Blog", origins: ["https://blog.example.com"] });
    const agent = agentOf(owner);
    now = new Date("2026-11-06T12:01:00Z");
    const start = await svc.changes(agent);
    const [first, last] = (await svc.mySites(agent)).map((s) => s.id) as [string, string];
    expect([first, last].sort()).toEqual([site.id, other.id].sort());

    // While the sites are read one by one: a report on the one already read, then a later one on the one still to come.
    const made: string[] = [];
    let busy = false;
    beforeSend(svc, async (c) => {
      const pk = Object.values((c.input.ExpressionAttributeValues ?? {}) as Record<string, unknown>).find((v) => String(v).startsWith("SITE#"));
      if (busy || made.length || c.constructor.name !== "QueryCommand" || pk !== `SITE#${last}`) return;
      busy = true;
      now = new Date("2026-11-06T12:01:01Z");
      made.push((await svc.createReport(widgetUser(first), { body: "On the site already read", page })).id);
      now = new Date("2026-11-06T12:01:02Z");
      made.push((await svc.createReport(widgetUser(last), { body: "On the site read next", page })).id);
      busy = false;
    });
    const seen: string[] = [];
    let cursor = start.cursor;
    for (const t of ["12:01:00", "12:01:10", "12:01:30", "12:02:00"]) {
      if (made.length) now = new Date(`2026-11-06T${t}Z`);
      const ch = await svc.changes(agent, cursor);
      cursor = ch.cursor;
      seen.push(...ch.events.filter((e) => e.type === "item.created").map((e) => e.itemId!));
    }
    expect(made).toHaveLength(2);
    expect(seen).toEqual(made); // both, once each, in the order they were made
  });

  it("a change still being saved holds nothing up and is not skipped, for as long as a request may run", async () => {
    let now = new Date("2026-11-06T12:00:00Z");
    const { svc, owner, site, user } = await setup({ now: () => now });
    const agent = agentOf(owner);
    now = new Date("2026-11-06T12:01:00Z");
    let cursor = (await svc.changes(agent)).cursor;
    const seen: string[] = [];
    const poll = async () => {
      const ch = await svc.changes(agent, cursor);
      cursor = ch.cursor;
      seen.push(...ch.events.filter((e) => e.type === "item.created").map((e) => e.itemId!));
    };
    // The event of the first report is timed at 12:01:00 and saved 14 seconds later. The second report is quick.
    let second = "";
    let held = false;
    beforeSend(svc, async (c) => {
      if (held || c.constructor.name !== "PutCommand" || !String((c.input as { Item?: { sk?: string } }).Item?.sk).startsWith("LOG#")) return;
      held = true;
      now = new Date("2026-11-06T12:01:05Z");
      second = (await svc.createReport(user, { body: "The second", page })).id;
      now = new Date("2026-11-06T12:01:14Z");
      await poll();
    });
    const first = (await svc.createReport(user, { body: "The first", page })).id;
    expect(seen).toEqual([]);
    now = new Date("2026-11-06T12:01:30Z");
    await poll();
    expect(seen).toEqual([first, second]);
  });

  it("changes come a page at a time, in order across sites, each once", async () => {
    let now = new Date("2026-11-06T12:00:00Z");
    const { svc, owner, site, user } = await setup({ now: () => now });
    const other = await svc.createSite(owner, { name: "Blog", origins: ["https://blog.example.com"] });
    const made: string[] = [];
    for (let i = 1; i <= 7; i++) {
      now = new Date(Date.parse("2026-11-06T12:00:00Z") + i * 1000);
      made.push((await svc.createReport(i % 3 ? user : widgetUser(other.id), { body: `Report ${i}`, page })).id);
    }
    now = new Date("2026-11-06T12:05:00Z");
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let more = true; more; ) {
      const ch = await svc.changes(agentOf(owner), cursor, 2);
      expect(ch.events.length).toBeLessThanOrEqual(2);
      more = ch.events.length > 0;
      cursor = ch.cursor;
      seen.push(...ch.events.filter((e) => e.type === "item.created").map((e) => e.itemId!));
    }
    expect(seen.filter((id) => made.includes(id))).toEqual(made);
  });

  it("an answer whose event can't be saved is not saved either, and can be given again", async () => {
    const { svc, owner, site } = await setup();
    const q = await svc.createItem(agentOf(owner), site.id, { kind: "decision", decision: { question: "Ship it?", options: [], blocking: false } }, { asker: { name: "lead" } });
    let fail = true;
    beforeSend(svc, (c) => {
      if (fail && /^(Put|TransactWrite)Command$/.test(c.constructor.name)) throw new Error("the database is away");
    });
    await expect(svc.answer(owner, site.id, q.id, { text: "Yes" })).rejects.toThrow("the database is away");
    expect((await svc.getItem(owner, site.id, q.id)).item.decision!.status).toBe("waiting");
    fail = false;
    const a = await svc.answer(owner, site.id, q.id, { text: "Yes" });
    expect(a).toMatchObject({ status: "answered", decision: { status: "answered", answer: { text: "Yes" } } });
    expect((await svc.getItem(owner, site.id, q.id)).item).toEqual(a);
  });

  it("a database busy with another write to the question is asked again, and is never taken for an answered question", async () => {
    const { svc, owner, site } = await setup();
    const ask = () => svc.createItem(agentOf(owner), site.id, { kind: "decision", decision: { question: "Ship it?", options: [], blocking: false } }, { asker: { name: "lead" } });
    let busy = 0;
    beforeSend(svc, (c) => {
      if (c.constructor.name !== "TransactWriteCommand" || busy-- <= 0) return;
      throw Object.assign(new Error("busy"), { name: "TransactionCanceledException", CancellationReasons: [{ Code: "TransactionConflict" }, { Code: "None" }] });
    });
    const one = await ask();
    busy = 2;
    expect((await svc.answer(owner, site.id, one.id, { text: "Yes" })).status).toBe("answered");
    const two = await ask();
    busy = 99;
    await expect(svc.answer(owner, site.id, two.id, { text: "Yes" })).rejects.toThrow("busy");
    busy = 0;
    expect((await svc.getItem(owner, site.id, two.id)).item.decision!.status).toBe("waiting");
    // The same for a plain update that meets a transaction.
    let met = 0;
    beforeSend(svc, (c) => {
      if (c.constructor.name === "UpdateCommand" && met++ === 0) throw Object.assign(new Error("busy"), { name: "TransactionConflictException" });
    });
    expect((await svc.updateItem(owner, site.id, two.id, { title: "Ship it now?" })).title).toBe("Ship it now?");
    expect(met).toBe(2);
    let puts = 0;
    beforeSend(svc, (c) => {
      if (c.constructor.name === "PutCommand" && puts++ === 0) throw Object.assign(new Error("busy"), { name: "TransactionConflictException" });
    });
    met = 0;
    await svc.postMessage(owner, site.id, two.id, { body: "A note", visibility: "internal" });
    expect(puts).toBe(3); // the note, sent twice, and its event
    expect(met).toBe(2);
    expect((await svc.getItem(owner, site.id, two.id)).item.counts.messages).toBe(1);
  });

  it("a report is never there without its words", async () => {
    const { svc, owner, site, user } = await setup();
    let fail = true;
    beforeSend(svc, (c) => {
      const row = (c.input as { Item?: { sk?: string } }).Item?.sk ?? JSON.stringify((c.input as { TransactItems?: unknown[] }).TransactItems ?? "");
      if (fail && row.includes("MSG#")) throw new Error("the database is away");
    });
    const before = (await svc.listItems(owner, site.id)).length;
    await expect(svc.createReport(user, { body: "The words", page })).rejects.toThrow("the database is away");
    expect(await svc.listItems(owner, site.id)).toHaveLength(before);
    fail = false;
    const made = await svc.createReport(user, { body: "The words", page });
    expect((await svc.getItem(owner, site.id, made.id)).messages.map((m) => m.body)).toEqual(["The words"]);
  });

  it("a reply under way when auto-approve is switched off waits for a person", async () => {
    const { svc, owner, site, user, report } = await setup();
    for (const until of [null, new Date(Date.now() + 3600_000).toISOString()]) {
      await svc.setAutoApprove(owner, site.id, { on: true, until });
      let off = false;
      beforeSend(svc, async (c) => {
        // The reply has read the setting and is about to be saved.
        if (off || !/^(Put|TransactWrite)Command$/.test(c.constructor.name) || !JSON.stringify(c.input).includes("Fixed and live")) return;
        off = true;
        await svc.setAutoApprove(owner, site.id, { on: false });
      });
      const m = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed and live", visibility: "user", resolves: true });
      expect(off).toBe(true);
      expect(m.state).toBe("draft");
      expect(m.autoApproved).toBeUndefined();
    }
    expect((await svc.getItem(user, site.id, report.id)).messages).toHaveLength(1);
    const { item, messages } = await svc.getItem(owner, site.id, report.id);
    expect(messages).toHaveLength(3); // the report and one draft from each go: nothing was saved twice
    expect(item).toMatchObject({ status: "open", counts: { messages: 3, drafts: 2 } });
  });

  it("a reply near the end of auto-approve's time limit waits for a person", async () => {
    let now = new Date("2026-11-06T12:00:00Z");
    const { svc, owner, site, report } = await setup({ now: () => now });
    await svc.setAutoApprove(owner, site.id, { on: true, until: "2026-11-06T13:00:00Z" });
    const reply = async (time: string) => {
      now = new Date(`2026-11-06T${time}Z`);
      const said = svc.autoApproves((await svc.mySites(owner))[0]!);
      return { said, state: (await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed", visibility: "user" })).state };
    };
    expect(await reply("12:59:39")).toEqual({ said: true, state: "published" });
    expect(await reply("12:59:41")).toEqual({ said: false, state: "draft" });
    expect(await reply("13:00:01")).toEqual({ said: false, state: "draft" });
  });

  it("an agent's reply is judged by the site's settings as they are, not as a stale read has them", async () => {
    const { svc, owner, site, report } = await setup();
    const reads: unknown[] = [];
    beforeSend(svc, (c) => {
      const i = c.input as { Key?: { pk?: string; sk?: string }; ConsistentRead?: boolean };
      if (c.constructor.name === "GetCommand" && i.Key?.pk === `SITE#${site.id}` && i.Key.sk === "META") reads.push(i.ConsistentRead);
    });
    await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed", visibility: "user" });
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((r) => r === true)).toBe(true);
  });

  it("of an answer and a withdrawal at the same moment, the first stands and the second is refused", async () => {
    const { svc, owner, site } = await setup();
    const agent = agentOf(owner);
    const ask = () =>
      svc.createItem(agent, site.id, { kind: "decision", decision: { question: "Ship it?", options: [], blocking: false } }, { asker: { name: "lead" } });
    for (const first of ["answer", "withdraw"] as const) {
      const q = await ask();
      const act = {
        answer: () => svc.answer(owner, site.id, q.id, { text: "Yes, ship it" }),
        withdraw: () => svc.withdrawQuestion(agent, site.id, q.id, "Decided myself"),
      };
      // The other one has read the question as waiting; the first is saved before it writes.
      let done = false;
      beforeSend(svc, async (c) => {
        if (done || c.constructor.name !== "TransactWriteCommand") return;
        done = true;
        await act[first]();
      });
      expect(await code(first === "answer" ? act.withdraw() : act.answer())).toBe("not_waiting");
      const { item } = await svc.getItem(owner, site.id, q.id);
      expect(item.decision!.status).toBe(first === "answer" ? "answered" : "withdrawn");
      expect(item.decision!.answer?.text).toBe(first === "answer" ? "Yes, ship it" : undefined);
      const log = await svc.db.query<{ type: string; itemId?: string }>(`SITE#${site.id}`, { prefix: "LOG#" });
      const ended = log.filter((e) => e.itemId === q.id && e.type !== "question.asked").map((e) => e.type);
      expect(ended).toEqual([first === "answer" ? "question.answered" : "question.withdrawn"]);
    }
  });

  it("a question with no options needs a written answer; withdraw takes it off the queue", async () => {
    const { svc, owner, site } = await setup();
    const agent = agentOf(owner);
    const q = await svc.createItem(agent, site.id, { kind: "decision", decision: { question: "Why?" } }, { asker: { name: "lead" } });
    expect(await code(svc.answer(owner, site.id, q.id, {}))).toBe("invalid_request");
    const q2 = await svc.createItem(agent, site.id, { kind: "decision", decision: { question: "Still?" } }, { asker: { name: "lead" } });
    await svc.withdrawQuestion(agent, site.id, q2.id, "Found it");
    const att = await svc.attention(owner);
    expect(att.decisions.map((d) => d.item.id)).toEqual([q.id]);
  });

  it("attention lists drafts, unanswered reports and new user messages", async () => {
    const { svc, owner, site, user, report } = await setup();
    let att = await svc.attention(owner);
    expect(att.unanswered.map((x) => x.item.id)).toEqual([report.id]);
    await svc.postMessage(owner, site.id, report.id, { body: "Looking", visibility: "user" });
    await svc.postMessage(user, site.id, report.id, { body: "Thanks, any news?" });
    await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Soon", visibility: "user" });
    att = await svc.attention(owner);
    expect(att.unanswered).toHaveLength(0);
    expect(att.newFromUsers.map((x) => x.message.body)).toEqual(["Thanks, any news?"]);
    expect(att.drafts.map((x) => x.message.body)).toEqual(["Soon"]);
  });
});

describe("tokens, invites, keys", () => {
  it("personal access tokens resolve to a limited agent and can be revoked", async () => {
    const { svc, owner, site } = await setup();
    const { token, pat } = await svc.createToken(owner, { name: "CI agent", sites: [site.id], scopes: ["read"], expiresInDays: 30 });
    expect(token).toMatch(/^ann_pat_/);
    const p = await svc.principalFromPat(token);
    expect(p?.sites).toEqual([site.id]);
    expect([...p!.scopes]).toEqual(["read"]);
    expect(JSON.stringify(await svc.listTokens(owner))).not.toContain(token);
    await svc.revokeToken(owner, pat.id);
    expect(await svc.principalFromPat(token)).toBeUndefined();
    expect(await svc.principalFromPat("ann_pat_nope")).toBeUndefined();
  });

  it("an all-sites token sees a site created afterwards; a token with a list does not", async () => {
    let ahead = 0;
    const { svc, owner, site } = await setup({ now: () => new Date(Date.now() + ahead) });
    const all = await svc.createToken(owner, { name: "All", allSites: true, scopes: ["read"] });
    const some = await svc.createToken(owner, { name: "Some", sites: [site.id], scopes: ["read"] });
    expect(all.pat).toMatchObject({ allSites: true, sites: [] });
    expect(some.pat.allSites).toBeUndefined();
    const later = await svc.createSite(owner, { name: "Blog", origins: ["https://blog.example.com"] });
    const pAll = (await svc.principalFromPat(all.token))!;
    const pSome = (await svc.principalFromPat(some.token))!;
    expect(pAll.sites).toBeNull();
    expect((await svc.mySites(pAll)).map((s) => s.id)).toEqual([site.id, later.id]);
    expect((await svc.mySites(pSome)).map((s) => s.id)).toEqual([site.id]);
    ahead = 21_000;
    expect((await svc.changes(pAll)).events.some((e) => e.siteId === later.id)).toBe(true);
    expect((await svc.changes(pSome)).events.some((e) => e.siteId === later.id)).toBe(false);
    expect((await svc.listTokens(owner)).find((t) => t.name === "All")).toMatchObject({ allSites: true, sites: [] });
  });

  it("an all-sites token ignores a list sent with it", async () => {
    const { svc, owner, site } = await setup();
    const { pat } = await svc.createToken(owner, { name: "Both", allSites: true, sites: [site.id], scopes: ["read"] });
    expect(pat).toMatchObject({ allSites: true, sites: [] });
  });

  it("an empty or missing list without allSites means no sites", async () => {
    const { svc, owner, site } = await setup();
    const { token } = await svc.createToken(owner, { name: "Emptied", sites: [site.id], scopes: ["read"] });
    const [row] = await svc.db.query<{ pk: string; sk: string; hash: string }>(`USER#${owner.userId}`, { prefix: "PAT#" });
    for (const sites of [[], undefined]) {
      await svc.db.update(`PAT#${row!.hash}`, "META", { sites });
      const p = (await svc.principalFromPat(token))!;
      expect(p.sites).toEqual([]);
      expect(await svc.mySites(p)).toEqual([]);
      expect((await svc.changes(p)).events).toEqual([]);
      expect(await code(svc.access(p, site.id, "viewer", "read"))).toBe("not_found");
    }
  });

  it("an all-sites token loses a site the person has left, and can only read where they are a viewer", async () => {
    const { svc, owner, site, report } = await setup();
    const second = await svc.createSite(owner, { name: "Blog", origins: ["https://blog.example.com"] });
    const other = await person(svc, "Sam Member");
    await svc.addMember(site.id, other.userId, "member");
    await svc.addMember(second.id, other.userId, "viewer");
    const { token } = await svc.createToken(other, { name: "All", allSites: true, scopes: ["read", "reply", "decide"] });
    const p = (await svc.principalFromPat(token))!;
    expect((await svc.mySites(p)).map((s) => s.id)).toEqual([site.id, second.id]);
    expect(await code(svc.access(p, second.id, "viewer", "read"))).toBe("ok");
    expect(await code(svc.createItem(p, second.id, { kind: "conversation", title: "Hello" }))).toBe("forbidden");
    expect(await code(svc.createItem(p, site.id, { kind: "conversation", title: "Hello", body: "Hello" }))).toBe("ok");
    await svc.removeMember(owner, site.id, other.userId);
    expect((await svc.mySites(p)).map((s) => s.id)).toEqual([second.id]);
    expect(await code(svc.getItem(p, site.id, report.id))).toBe("not_found");
  });

  it("allSites must be the boolean true, from a member or owner of at least one site", async () => {
    const { svc, owner, site } = await setup();
    for (const allSites of ["true", 1, "1", false, {}]) {
      const e = await svc.createToken(owner, { name: "T", allSites, scopes: ["read"] }).catch((x: HttpError) => x);
      expect(e).toMatchObject({ status: 400, code: "invalid_request", message: "Choose at least one site." });
    }
    const listed = await svc.createToken(owner, { name: "T", allSites: "true", sites: [site.id], scopes: ["read"] });
    expect((await svc.principalFromPat(listed.token))?.sites).toEqual([site.id]);
    const viewer = await person(svc, "Vic Viewer");
    expect(await code(svc.createToken(viewer, { name: "T", allSites: true, scopes: ["read"] }))).toBe("forbidden");
    await svc.addMember(site.id, viewer.userId, "viewer");
    expect(await code(svc.createToken(viewer, { name: "T", allSites: true, scopes: ["read"] }))).toBe("forbidden");
  });

  it("a site made by an all-sites agent leaves its record as it was", async () => {
    const { svc, owner } = await setup();
    const { token } = await svc.createToken(owner, { name: "Setup", allSites: true, scopes: ["read", "sites"] });
    const made = await svc.createSite((await svc.principalFromPat(token))!, { name: "Blog", origins: ["https://blog.example.com"] });
    const p = (await svc.principalFromPat(token))!;
    expect(p.sites).toBeNull();
    expect((await svc.mySites(p)).some((s) => s.id === made.id)).toBe(true);
    expect((await svc.listTokens(owner))[0]).toMatchObject({ allSites: true, sites: [] });
  });

  it("mcpPrincipal: an allSites grant gives null sites, an old record its list, an empty or missing list none", async () => {
    const { svc, owner, site } = await setup();
    const g = { clientId: "c1", clientName: "Claude Code", scopes: ["read"] };
    await svc.recordGrant(owner.userId, { ...g, grantId: "g-all", sites: [], allSites: true });
    await svc.recordGrant(owner.userId, { ...g, grantId: "g-old", sites: [site.id] });
    await svc.recordGrant(owner.userId, { ...g, grantId: "g-none", sites: [] });
    await svc.recordGrant(owner.userId, { ...g, grantId: "g-missing", sites: undefined as unknown as string[] });
    const sitesOf = async (gid: string) => (await mcpPrincipal({ sub: owner.userId, gid }, svc)).sites;
    expect(await sitesOf("g-all")).toBeNull();
    expect(await sitesOf("g-old")).toEqual([site.id]);
    expect(await sitesOf("g-none")).toEqual([]);
    expect(await sitesOf("g-missing")).toEqual([]);
    expect((await svc.listAgents(owner)).find((a) => a.grantId === "g-all")).toMatchObject({ allSites: true, sites: [] });
  });

  it("an invite is single use and adds the member",async () => {
    const { svc, owner, site } = await setup();
    const inv = await svc.createInvite(owner, "ana@example.com", { siteId: site.id, role: "member" });
    const token = inv.url.split("/").pop()!;
    expect((await svc.peekInvite(token))?.email).toBe("ana@example.com");
    const ana = await svc.createUser("Ana", "ana@example.com");
    await svc.acceptInvite(token, ana);
    expect(await code(svc.acceptInvite(token, ana))).toBe("invite_used");
    const { members } = await svc.listMembers(owner, site.id);
    expect(members.find((m) => m.userId === ana)?.role).toBe("member");
  });

  it("site keys: public Ed25519 only; retired keys are not active", async () => {
    const { svc, owner, site } = await setup();
    const x = "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo";
    expect(await code(svc.addKey(owner, site.id, { publicKeyJwk: { kty: "OKP", crv: "Ed25519", x, d: x } }))).toBe("invalid_request");
    const k = await svc.addKey(owner, site.id, { kid: "k1", publicKeyJwk: { kty: "OKP", crv: "Ed25519", x } });
    expect((await svc.activeSiteKey(site.id, k.kid))?.kid).toBe("k1");
    await svc.retireKey(owner, site.id, "k1");
    expect(await svc.activeSiteKey(site.id, "k1")).toBeUndefined();
  });

  it("jti replay guard and recovery codes are single use", async () => {
    const { svc, owner } = await setup();
    expect(await svc.rememberJti("s", "j1", 9999999999)).toBe(true);
    expect(await svc.rememberJti("s", "j1", 9999999999)).toBe(false);
    const codes = await svc.newRecoveryCodes(owner.userId);
    const u = await svc.getUser(owner.userId);
    expect(await svc.useRecoveryCode(u!.email, codes[0]!)).toBe(owner.userId);
    expect(await svc.useRecoveryCode(u!.email, codes[0]!)).toBeUndefined();
  });
});

describe("resolved by the team, closed by the reporter", () => {
  it("a reply with resolves: true marks the report resolved when it is published at once", async () => {
    const { svc, owner, site, user, report } = await setup();
    await svc.setAutoApprove(owner, site.id, { on: true });
    const m = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed and live", visibility: "user", resolves: true });
    expect(m.state).toBe("published");
    expect(m.resolves).toBe(true);
    expect((await svc.getItem(user, site.id, report.id)).item.status).toBe("resolved");
    expect((await svc.mySites(owner))[0]!.counts!.open).toBe(0);
  });

  it("a draft with resolves: true changes nothing until approved, and undo puts the status back", async () => {
    let now = new Date("2026-11-06T12:00:00Z");
    const { svc, owner, site, user, report } = await setup({ now: () => now });
    await svc.updateItem(owner, site.id, report.id, { status: "in_progress" });
    const draft = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed", visibility: "user", resolves: true });
    expect((await svc.getItem(owner, site.id, report.id)).item.status).toBe("in_progress");
    await svc.approve(owner, site.id, report.id, draft.id);
    expect((await svc.getItem(owner, site.id, report.id)).item.status).toBe("resolved");
    now = new Date("2026-11-06T12:00:05Z");
    await svc.undo(owner, site.id, report.id, draft.id);
    expect((await svc.getItem(owner, site.id, report.id)).item.status).toBe("in_progress");
    await svc.approve(owner, site.id, report.id, draft.id);
    now = new Date("2026-11-06T12:00:20Z");
    expect((await svc.getItem(user, site.id, report.id)).item.status).toBe("resolved");
  });

  it("resolves needs the status scope and is ignored on internal notes", async () => {
    const { svc, owner, site, report } = await setup();
    const noStatus = agentOf(owner, ["read", "reply", "reply:user"]);
    expect(await code(svc.postMessage(noStatus, site.id, report.id, { body: "Fixed", visibility: "user", resolves: true }))).toBe("insufficient_scope");
    const note = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Cause found", visibility: "internal", resolves: true });
    expect(note.resolves).toBeUndefined();
    expect((await svc.getItem(owner, site.id, report.id)).item.status).toBe("open");
  });

  it("only the reporter closes, only a resolved report, and a reply opens it again", async () => {
    const { svc, owner, site, user, report } = await setup();
    expect(await code(svc.closeReport(user, report.id))).toBe("not_resolved");
    await svc.updateItem(owner, site.id, report.id, { status: "resolved" });
    expect(await code(svc.closeReport(widgetUser(site.id, "someone-else", "Kim"), report.id))).toBe("not_found");
    const closed = await svc.closeReport(user, report.id);
    expect(closed.status).toBe("closed");
    expect((await svc.closeReport(user, report.id)).status).toBe("closed");
    const log = await svc.listLog(owner, site.id);
    expect(log.some((e) => e.type === "item.updated" && e.detail?.status === "closed" && e.actor.kind === "user")).toBe(true);
    await svc.postMessage(user, site.id, report.id, { body: "It broke again" });
    expect((await svc.getItem(user, site.id, report.id)).item.status).toBe("waiting_on_us");
  });

  it("the team can close a report too", async () => {
    const { svc, owner, site, report } = await setup();
    const it2 = await svc.updateItem(owner, site.id, report.id, { status: "closed" });
    expect(it2.status).toBe("closed");
    expect((await svc.mySites(owner))[0]!.counts!.unanswered).toBe(0);
  });
});

describe("membership", () => {
  /** Makes the database refuse any write to the person's own copy of the membership. */
  const refuseUserSide = (svc: Awaited<ReturnType<typeof freshService>>) =>
    beforeSend(svc, (c) => {
      const writes = c.input.TransactItems?.map((t) => (t.Delete ?? t.Update)!) ?? (/^(Delete|Update)Command$/.test(c.constructor.name) ? [c.input as Write] : []);
      for (const w of writes) if (w.Key.pk.startsWith("USER#")) w.ConditionExpression = "attribute_not_exists(pk)";
    });
  async function withMember() {
    const s = await setup();
    const other = await person(s.svc, "Sam Member");
    await s.svc.addMember(s.site.id, other.userId, "member");
    const both = async () =>
      [await s.svc.db.get(`SITE#${s.site.id}`, `MEMBER#${other.userId}`, true), await s.svc.db.get(`USER#${other.userId}`, `SITE#${s.site.id}`, true)].map((r) => r?.role);
    return { ...s, other, both };
  }

  it("the role is read strongly consistently, so a removal counts at once", async () => {
    const { svc, site, other } = await withMember();
    const reads: unknown[] = [];
    beforeSend(svc, (c) => {
      if (c.constructor.name === "GetCommand" && c.input.Key!.sk.startsWith("MEMBER#")) reads.push(c.input.ConsistentRead);
    });
    await svc.access(other, site.id, "viewer");
    expect(reads).toEqual([true]);
  });

  it("the list of a person's sites is read strongly consistently too", async () => {
    const { svc, other } = await withMember();
    const reads: unknown[] = [];
    beforeSend(svc, (c) => {
      if (/^(Query|Get)Command$/.test(c.constructor.name)) reads.push((c.input as { ConsistentRead?: boolean }).ConsistentRead);
    });
    await svc.mySites(other, false);
    expect(reads).toEqual([true, true]); // the memberships, then the site itself
  });

  it("changes and decisions are read strongly consistently", async () => {
    const { svc, owner } = await setup();
    const reads: unknown[] = [];
    beforeSend(svc, (c) => {
      if (/^(Query|Get)Command$/.test(c.constructor.name)) reads.push((c.input as { ConsistentRead?: boolean }).ConsistentRead);
    });
    await svc.changes(owner);
    await svc.changes(owner, "0");
    await svc.decisions(owner);
    expect(reads).toEqual(Array(9).fill(true)); // three each: the memberships, the site, its records
  });

  it("a token without the read right gets no list, change or decision from any site", async () => {
    const { svc, owner } = await setup();
    const { token } = await svc.createToken(owner, { name: "Set-up only", allSites: true, scopes: ["sites"] });
    const agent = (await svc.principalFromPat(token))!;
    for (const list of [() => svc.mySites(agent), () => svc.changes(agent), () => svc.decisions(agent)]) {
      await expect(list()).rejects.toMatchObject({ status: 403, code: "insufficient_scope" });
    }
  });

  it("a removal deletes both records or neither", async () => {
    const { svc, owner, site, other, both } = await withMember();
    await svc.removeMember(owner, site.id, other.userId);
    expect(await both()).toEqual([undefined, undefined]);
    await svc.addMember(site.id, other.userId, "member");
    refuseUserSide(svc);
    await expect(svc.removeMember(owner, site.id, other.userId)).rejects.toThrow();
    expect(await both()).toEqual(["member", "member"]);
  });

  it("a role change updates both records or neither", async () => {
    const { svc, owner, site, other, both } = await withMember();
    expect(await svc.setMemberRole(owner, site.id, other.userId, "viewer")).toMatchObject({ userId: other.userId, role: "viewer" });
    expect(await both()).toEqual(["viewer", "viewer"]);
    refuseUserSide(svc);
    await expect(svc.setMemberRole(owner, site.id, other.userId, "owner")).rejects.toThrow();
    expect(await both()).toEqual(["viewer", "viewer"]);
  });
});

describe("updates on a person's reports (widget)", () => {
  // The clock: each step moves it on, so "since" comparisons are exact.
  async function clocked() {
    let now = new Date("2026-12-18T09:00:00Z");
    const s = await setup({ now: () => now });
    const at = (iso: string) => (now = new Date(iso));
    const seen = async (asAt: string, intro?: boolean) => s.svc.markUpdatesSeen(s.user, { asAt, ...(intro ? { intro } : {}) });
    return { ...s, at, seen };
  }

  it("the first check is the baseline; the first-use explanation is for people with no reports, once", async () => {
    const { svc, site, user, at } = await clocked();
    at("2026-12-18T09:01:00Z");
    expect(await svc.updatesFor(user)).toEqual({ user: user.userId, asAt: "2026-12-18T09:01:00.000Z", since: "2026-12-18T09:01:00.000Z", intro: false, updates: [] });
    const newcomer = widgetUser(site.id, "host-user-9", "Nia Brook");
    const first = await svc.updatesFor(newcomer);
    expect(first.intro).toBe(true);
    await svc.markUpdatesSeen(newcomer, { asAt: first.asAt });
    expect((await svc.updatesFor(newcomer)).intro).toBe(true);
    await svc.markUpdatesSeen(newcomer, { asAt: first.asAt, intro: true });
    expect((await svc.updatesFor(newcomer)).intro).toBe(false);
  });

  it("a team reply is news once: counted, quoted, and gone after it is shown", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    await svc.postMessage(owner, site.id, report.id, { body: `Fixed:\n\n  VAT is now added once. ${"x".repeat(400)}`, visibility: "user" });
    at("2026-12-18T10:05:00Z");
    const u = await svc.updatesFor(user);
    expect(u.since).toBe("2026-12-18T09:00:00.000Z");
    expect(u.updates).toHaveLength(1);
    const [one] = u.updates;
    expect(one!.item.id).toBe(report.id);
    expect(one!.item.counts.drafts).toBe(0);
    expect(one!).toMatchObject({ replies: 1, authors: 1, at: "2026-12-18T10:00:00.000Z" });
    expect(one!.status).toBeUndefined();
    expect(one!.latest!.author).toBe("Riley Chen");
    expect(one!.latest!.body.startsWith("Fixed: VAT is now added once. xxx")).toBe(true);
    expect(one!.latest!.body).toHaveLength(278);
    await seen(u.asAt);
    expect((await svc.updatesFor(user)).updates).toEqual([]);
  });

  it("a draft is news only once approved and released; undo takes it back", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    const draft = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed now", visibility: "user" });
    expect((await svc.updatesFor(user)).updates).toEqual([]);
    await svc.approve(owner, site.id, report.id, draft.id);
    at("2026-12-18T10:00:05Z");
    const during = await svc.updatesFor(user);
    expect(during.updates).toEqual([]);
    await svc.undo(owner, site.id, report.id, draft.id);
    at("2026-12-18T10:00:30Z");
    expect((await svc.updatesFor(user)).updates).toEqual([]);

    // Approved again; the person is shown "nothing new" inside the 10 seconds, and still hears of it after.
    at("2026-12-18T10:01:00Z");
    await svc.approve(owner, site.id, report.id, draft.id);
    at("2026-12-18T10:01:14Z");
    const early = await svc.updatesFor(user);
    expect(early.updates).toEqual([]);
    await seen(early.asAt);
    at("2026-12-18T10:01:30Z");
    const late = await svc.updatesFor(user);
    expect(late.since).toBe("2026-12-18T10:01:04.000Z");
    expect(late.updates.map((x) => [x.replies, x.latest?.at])).toEqual([[1, "2026-12-18T10:01:10.000Z"]]);
  });

  it("internal notes and the person's own replies are not news; another site user's reply is", async () => {
    const { svc, owner, site, user, report, at } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    await svc.postMessage(owner, site.id, report.id, { body: "Cause found", visibility: "internal" });
    await svc.postMessage(user, site.id, report.id, { body: "Still broken" });
    at("2026-12-18T10:01:00Z");
    expect((await svc.updatesFor(user)).updates).toEqual([]);
    await svc.postMessage(widgetUser(site.id, "host-user-2", "Kim Lee"), site.id, report.id, { body: "Same for me" });
    at("2026-12-18T10:01:30Z");
    await svc.postMessage(owner, site.id, report.id, { body: "Looking now", visibility: "user" });
    at("2026-12-18T10:02:00Z");
    const [one] = (await svc.updatesFor(user)).updates;
    expect(one).toMatchObject({ replies: 2, authors: 2, latest: { author: "Riley Chen", body: "Looking now" } });
  });

  it("in progress and resolved are news once; the person's own close is not", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    await svc.updateItem(owner, site.id, report.id, { status: "in_progress" });
    at("2026-12-18T10:01:00Z");
    let u = await svc.updatesFor(user);
    expect(u.updates.map((x) => [x.status, x.replies, x.at])).toEqual([["in_progress", 0, "2026-12-18T10:00:00.000Z"]]);
    await seen(u.asAt);
    at("2026-12-18T10:02:00Z");
    await svc.updateItem(owner, site.id, report.id, { status: "in_progress" });
    expect((await svc.updatesFor(user)).updates).toEqual([]);

    at("2026-12-18T11:00:00Z");
    await svc.updateItem(owner, site.id, report.id, { status: "resolved" });
    at("2026-12-18T11:01:00Z");
    u = await svc.updatesFor(user);
    expect(u.updates.map((x) => [x.status, x.item.status])).toEqual([["resolved", "resolved"]]);
    await seen(u.asAt);
    at("2026-12-18T11:02:00Z");
    await svc.closeReport(user, report.id);
    expect((await svc.updatesFor(user)).updates).toEqual([]);
  });

  it("only the person's own reports, only on their own site", async () => {
    const { svc, owner, site, user, report, at } = await clocked();
    const other = widgetUser(site.id, "host-user-2", "Kim Lee");
    await svc.updatesFor(user);
    await svc.updatesFor(other);
    at("2026-12-18T10:00:00Z");
    await svc.postMessage(owner, site.id, report.id, { body: "Fixed", visibility: "user" });
    at("2026-12-18T10:01:00Z");
    expect((await svc.updatesFor(user)).updates).toHaveLength(1);
    expect((await svc.updatesFor(other)).updates).toEqual([]);
    const site2 = await svc.createSite(owner, { name: "Second Shop", origins: ["https://two.example.com"] });
    const sameIdThere = widgetUser(site2.id);
    expect(await svc.updatesFor(sameIdThere)).toMatchObject({ intro: true, updates: [] });
  });

  it("seen moves only forward, never past now, and checks what it is given", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    await seen("2027-01-01T00:00:00Z");
    expect((await svc.updatesFor(user)).since).toBe("2026-12-18T10:00:00.000Z");
    await seen("2026-12-18T09:30:00Z");
    expect((await svc.updatesFor(user)).since).toBe("2026-12-18T10:00:00.000Z");
    at("2026-12-18T10:00:01Z");
    await svc.postMessage(owner, site.id, report.id, { body: "Fixed", visibility: "user" });
    at("2026-12-18T10:00:11Z");
    expect((await svc.updatesFor(user)).updates).toHaveLength(1);
    expect(await code(svc.markUpdatesSeen(user, {}))).toBe("invalid_request");
    expect(await code(svc.markUpdatesSeen(user, { asAt: "yesterday" }))).toBe("invalid_request");
    expect(await code(svc.markUpdatesSeen(user, { asAt: "2026-12-18T10:00:00Z", intro: "yes" }))).toBe("invalid_request");
  });

  it("a resolving reply and its status are news together, only once the undo window has passed", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    const draft = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed now", visibility: "user", resolves: true });
    await svc.approve(owner, site.id, report.id, draft.id);
    at("2026-12-18T10:00:05Z");
    const undone = await svc.updatesFor(user);
    expect(undone.updates).toEqual([]);
    await seen(undone.asAt);
    await svc.undo(owner, site.id, report.id, draft.id);
    at("2026-12-18T10:00:30Z");
    expect((await svc.updatesFor(user)).updates).toEqual([]);

    // Approved again and left: the check inside the window does not cost them the news after it.
    at("2026-12-18T10:01:00Z");
    await svc.approve(owner, site.id, report.id, draft.id);
    at("2026-12-18T10:01:15Z");
    const early = await svc.updatesFor(user);
    expect(early.updates).toEqual([]);
    await seen(early.asAt);
    at("2026-12-18T10:01:22Z");
    const late = await svc.updatesFor(user);
    expect(late.updates.map((x) => [x.status, x.replies, x.latest?.body])).toEqual([["resolved", 1, "Fixed now"]]);
    await seen(late.asAt);
    expect((await svc.updatesFor(user)).updates).toEqual([]);
  });

  it("a report saved as resolved waits the same time, and shows when it really happened", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    await svc.updateItem(owner, site.id, report.id, { status: "resolved" });
    at("2026-12-18T10:00:15Z");
    const early = await svc.updatesFor(user);
    expect(early.updates).toEqual([]);
    await seen(early.asAt);
    at("2026-12-18T10:00:22Z");
    expect((await svc.updatesFor(user)).updates.map((x) => [x.status, x.at])).toEqual([["resolved", "2026-12-18T10:00:00.000Z"]]);
  });

  it("a status set after the check's time waits for the next check, and is told once", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:10Z");
    // The team moves the report after the check has taken its time and before it reads the reports.
    let moved = false;
    beforeSend(svc, async (c) => {
      if (moved || c.constructor.name !== "QueryCommand") return;
      moved = true;
      at("2026-12-18T10:00:11Z");
      await svc.updateItem(owner, site.id, report.id, { status: "in_progress" });
    });
    const first = await svc.updatesFor(user);
    expect(moved).toBe(true);
    expect(first).toMatchObject({ asAt: "2026-12-18T10:00:00.000Z", updates: [] });
    await seen(first.asAt);
    at("2026-12-18T10:00:22Z");
    const next = await svc.updatesFor(user);
    expect(next.updates.map((x) => x.status)).toEqual(["in_progress"]);
    await seen(next.asAt);
    expect((await svc.updatesFor(user)).updates).toEqual([]);
  });

  it("a reply saved late, while a check runs, is told at the next check, once", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    // The reply has its time, and is stored only after the check below has answered and been marked as seen.
    let release = () => {};
    const checked = new Promise<void>((r) => (release = r));
    let held = () => {};
    const replyHeld = new Promise<void>((r) => (held = r));
    beforeSend(svc, async (c) => {
      if (!c.input.Item?.sk.startsWith("MSG#")) return;
      held();
      await checked;
    });
    const reply = svc.postMessage(owner, site.id, report.id, { body: "Fixed", visibility: "user" });
    await replyHeld;
    at("2026-12-18T10:00:05Z");
    const during = await svc.updatesFor(user);
    expect(during.updates).toEqual([]);
    await seen(during.asAt);
    release();
    expect((await reply).releaseAt).toBe("2026-12-18T10:00:00.000Z");

    at("2026-12-18T10:01:00Z");
    const next = await svc.updatesFor(user);
    expect(next.updates.map((x) => [x.replies, x.latest?.body])).toEqual([[1, "Fixed"]]);
    await seen(next.asAt);
    at("2026-12-18T10:02:00Z");
    expect((await svc.updatesFor(user)).updates).toEqual([]);
  });

  it("undoing the approval of a resolving reply on an already resolved report is not news", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    await svc.updateItem(owner, site.id, report.id, { status: "resolved" });
    const draft = await svc.postMessage(agentOf(owner), site.id, report.id, { body: "Fixed now", visibility: "user", resolves: true });
    at("2026-12-18T10:01:00Z");
    const first = await svc.updatesFor(user);
    expect(first.updates.map((x) => x.status)).toEqual(["resolved"]);
    await seen(first.asAt);
    at("2026-12-18T10:02:00Z");
    await svc.approve(owner, site.id, report.id, draft.id);
    at("2026-12-18T10:02:05Z");
    await svc.undo(owner, site.id, report.id, draft.id);
    at("2026-12-18T10:03:00Z");
    expect((await svc.getItem(user, site.id, report.id)).item.status).toBe("resolved");
    expect((await svc.updatesFor(user)).updates).toEqual([]);
  });

  it("saving resolved again is not news; reopening and resolving again is", async () => {
    const { svc, owner, site, user, report, at, seen } = await clocked();
    const resolvedAt = async () => (await svc.db.get<{ resolvedAt?: string }>(`SITE#${site.id}`, `ITEM#${report.id}`, true))!.resolvedAt;
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    await svc.updateItem(owner, site.id, report.id, { status: "resolved" });
    at("2026-12-18T10:01:00Z");
    const first = await svc.updatesFor(user);
    expect(first.updates.map((x) => x.status)).toEqual(["resolved"]);
    await seen(first.asAt);
    at("2026-12-18T10:02:00Z");
    await svc.updateItem(owner, site.id, report.id, { status: "resolved" });
    expect(await resolvedAt()).toBe("2026-12-18T10:00:00.000Z");
    at("2026-12-18T10:03:00Z");
    expect((await svc.updatesFor(user)).updates).toEqual([]);

    await svc.updateItem(owner, site.id, report.id, { status: "open" });
    at("2026-12-18T10:04:00Z");
    await svc.updateItem(owner, site.id, report.id, { status: "resolved" });
    at("2026-12-18T10:05:00Z");
    expect((await svc.updatesFor(user)).updates.map((x) => [x.status, x.at])).toEqual([["resolved", "2026-12-18T10:04:00.000Z"]]);
  });

  it.each([false, true])("two tabs: an older time written last does not move it back (first-use mark sent with it: %s)", async (intro) => {
    const { svc, site, at } = await clocked();
    const newcomer = widgetUser(site.id, "host-user-9", "Nia Brook");
    await svc.updatesFor(newcomer);
    at("2026-12-18T10:10:00Z");
    // The older tab's write is held until the newer tab's is done.
    let release = () => {};
    const newerDone = new Promise<void>((r) => (release = r));
    let held = () => {};
    const olderHeld = new Promise<void>((r) => (held = r));
    let first = true;
    beforeSend(svc, async (c) => {
      if (!first || c.constructor.name !== "UpdateCommand" || !c.input.Key?.sk.startsWith("SITEUSER#")) return;
      first = false;
      held();
      await newerDone;
    });
    const older = svc.markUpdatesSeen(newcomer, { asAt: "2026-12-18T10:00:00Z", ...(intro ? { intro } : {}) });
    await olderHeld;
    await svc.markUpdatesSeen(newcomer, { asAt: "2026-12-18T10:05:00Z" });
    release();
    await older;
    expect(await svc.updatesFor(newcomer)).toMatchObject({ since: "2026-12-18T10:05:00.000Z", intro: !intro });
  });

  it("the check reads the reports and their messages strongly consistently; the lists do not", async () => {
    const { svc, owner, site, user, report, at } = await clocked();
    await svc.updatesFor(user);
    at("2026-12-18T10:00:00Z");
    await svc.postMessage(owner, site.id, report.id, { body: "Fixed", visibility: "user" });
    at("2026-12-18T10:01:00Z");
    const reads: unknown[] = [];
    beforeSend(svc, (c) => {
      if (c.constructor.name === "QueryCommand") reads.push([c.input.ExpressionAttributeValues![":p"], c.input.ConsistentRead ?? false]);
    });
    expect((await svc.updatesFor(user)).updates).toHaveLength(1);
    expect(reads).toEqual([["ITEM#", true], ["MSG#", true]]);
    reads.length = 0;
    await svc.listItems(user, site.id, { mine: true });
    expect(reads).toEqual([["ITEM#", false]]);
  });

  it("seen for someone else changes nothing: the sign-in changed while the dialogue was open", async () => {
    const { svc, site, user, at } = await clocked();
    const newcomer = widgetUser(site.id, "host-user-9", "Nia Brook");
    await svc.updatesFor(newcomer);
    at("2026-12-18T10:00:00Z");
    const asAt = "2026-12-18T10:00:00.000Z";
    await svc.markUpdatesSeen(newcomer, { asAt, intro: true, user: user.userId });
    expect(await svc.updatesFor(newcomer)).toMatchObject({ since: "2026-12-18T09:00:00.000Z", intro: true });
    expect(await code(svc.markUpdatesSeen(newcomer, { asAt, user: 9 }))).toBe("invalid_request");
    await svc.markUpdatesSeen(newcomer, { asAt, intro: true, user: newcomer.userId });
    expect(await svc.updatesFor(newcomer)).toMatchObject({ since: asAt, intro: false });
  });
});
