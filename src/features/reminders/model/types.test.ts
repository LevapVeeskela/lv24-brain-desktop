import { describe, expect, it } from "vitest";
import {
  REMINDER_LEAD_LABEL_KEYS,
  REMINDER_LEAD_PRESETS,
} from "@/entities/ideas";
import { REMINDER_LEADS } from "./types";

describe("reminder lead presets", () => {
  it("Settings and the idea drawer share one preset list", () => {
    expect(REMINDER_LEADS).toBe(REMINDER_LEAD_PRESETS);
    expect([...REMINDER_LEAD_PRESETS]).toEqual([0, 10, 60, 180, 1440]);
    for (const lead of REMINDER_LEAD_PRESETS) {
      expect(REMINDER_LEAD_LABEL_KEYS[lead]).toMatch(/^reminders\.lead\./);
    }
  });
});
