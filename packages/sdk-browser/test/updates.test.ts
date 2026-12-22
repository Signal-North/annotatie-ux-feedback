// "Updates on your reports": the sentence each changed report gets, the order they come in, and the
// panel's header line.
import type { Item, ReportUpdate } from "@annotatie/core";
import { describe, expect, it } from "vitest";
import { changedLine, newsLine, updateOrder } from "../src/ui/model.js";

const sam = { author: "Sam Okafor", body: "Fixed.", at: "2026-12-18T09:14:00.000Z" };

describe("newsLine", () => {
  it.each<[string, Pick<ReportUpdate, "replies" | "authors" | "latest" | "status">, string]>([
    ["resolved, with a reply", { replies: 1, authors: 1, latest: sam, status: "resolved" }, "Resolved: check it is sorted. New reply from Sam Okafor."],
    ["resolved, with replies", { replies: 2, authors: 1, latest: sam, status: "resolved" }, "Resolved: check it is sorted. 2 new replies from Sam Okafor."],
    ["resolved, no reply", { replies: 0, authors: 0, status: "resolved" }, "Resolved: check it is sorted."],
    ["in progress, with a reply", { replies: 1, authors: 1, latest: sam, status: "in_progress" }, "In progress: a fix is being made. New reply from Sam Okafor."],
    ["in progress, no reply", { replies: 0, authors: 0, status: "in_progress" }, "In progress: a fix is being made."],
    ["one reply", { replies: 1, authors: 1, latest: sam }, "New reply from Sam Okafor."],
    ["several replies, one author", { replies: 3, authors: 1, latest: sam }, "3 new replies from Sam Okafor."],
    ["several replies, several authors", { replies: 2, authors: 2, latest: { ...sam, author: "Lavanya Kodandaram" } }, "2 new replies. The latest is from Lavanya Kodandaram."],
  ])("%s", (_name, u, line) => {
    expect(newsLine(u)).toBe(line);
  });
});

describe("updateOrder", () => {
  const u = (id: string, at: string, extra: Partial<ReportUpdate>): ReportUpdate => ({ item: { id } as Item, replies: 0, authors: 0, at, ...extra });
  it("puts resolved first, then new replies, then in progress alone; newest first in each", () => {
    const list = [
      u("progress-old", "2026-12-10T00:00:00Z", { status: "in_progress" }),
      u("reply-old", "2026-12-11T00:00:00Z", { replies: 1, authors: 1 }),
      u("resolved-old", "2026-12-12T00:00:00Z", { status: "resolved" }),
      u("progress-reply", "2026-12-13T00:00:00Z", { status: "in_progress", replies: 1, authors: 1 }),
      u("resolved-new", "2026-12-14T00:00:00Z", { status: "resolved", replies: 1, authors: 1 }),
      u("progress-new", "2026-12-15T00:00:00Z", { status: "in_progress" }),
    ];
    expect(updateOrder(list).map((x) => x.item.id)).toEqual(["resolved-new", "resolved-old", "progress-reply", "reply-old", "progress-new", "progress-old"]);
  });
});

describe("changedLine", () => {
  it("counts reports and gives the time in the widget's own words", () => {
    expect(changedLine(1, "2026-12-12T16:02:00Z")).toBe("1 report has changed since 12 Dec 2026 at 16:02 UTC.");
    expect(changedLine(3, "2026-12-12T16:02:00Z")).toBe("3 reports have changed since 12 Dec 2026 at 16:02 UTC.");
  });
});
