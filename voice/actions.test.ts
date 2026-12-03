import { expect, test } from "bun:test";
import { tryListWindows, type Window } from "./actions";

const sample: Window[] = [{ address: "0xabc", title: "kitty", class: "kitty", workspace: 1 }];

test("tryListWindows passes a good list through", () => {
  expect(tryListWindows(() => sample)).toEqual(sample);
});

test("tryListWindows degrades a failing compositor to [] and logs once", () => {
  const messages: string[] = [];
  expect(tryListWindows(() => { throw new Error("hyprctl died"); }, (m) => messages.push(m))).toEqual([]);
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain("hyprctl died");
  // The warning is rate-limited to once per process.
  tryListWindows(() => { throw new Error("again"); }, (m) => messages.push(m));
  expect(messages).toHaveLength(1);
});
