import { describe, expect, it } from "vitest";
import { addNote, dropNotes, type Message, type Note, ordered } from "../src/messages.ts";

const note = (about: string, level: Note["level"], text = `${level} ${about}`): Note => ({
  about,
  level,
  text,
});

describe("the notes of what was done", () => {
  it("keeps one of each kind of work: a new error about the same replaces the old", () => {
    let list = addNote([], note("save", "error", "Not saved: the disk is full"));
    list = addNote(list, note("save", "error", "Not saved: the file is open elsewhere"));
    expect(list.map((n) => n.text)).toEqual(["Not saved: the file is open elsewhere"]);
  });

  it("piles up what is about different work, so nothing is lost", () => {
    let list = addNote([], note("save", "error"));
    list = addNote(list, note("settings", "warn"));
    list = addNote(list, note("export", "error"));
    expect(list.map((n) => n.about).sort()).toEqual(["export", "save", "settings"]);
  });

  it("takes an error away when the same work goes well, and keeps one success only", () => {
    let list = addNote([], note("save", "error"));
    list = addNote(list, note("export", "ok"));
    list = addNote(list, note("settings", "error"));
    list = addNote(list, note("save", "ok", "Saved"));
    expect(list.map((n) => `${n.about} ${n.level}`).sort()).toEqual(["save ok", "settings error"]);
  });

  it("drops what no longer holds", () => {
    const list = [note("save", "error"), note("list", "warn"), note("settings", "error")];
    expect(dropNotes(list, ["list", "save"]).map((n) => n.about)).toEqual(["settings"]);
    expect(dropNotes(list, (n) => n.level === "error").map((n) => n.about)).toEqual(["list"]);
  });
});

describe("the order of messages", () => {
  const m = (key: string, level: Message["level"]): Message => ({ key, level, text: key });

  it("puts the most serious first, and keeps the order of those alike", () => {
    const all = [m("a", "info"), m("b", "warn"), m("c", "error"), m("d", "ok"), m("e", "warn")];
    expect(ordered(all).map((x) => x.key)).toEqual(["c", "b", "e", "d", "a"]);
  });
});
