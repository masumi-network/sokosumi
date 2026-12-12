import { cmoV35 } from "./cmo-v35.js";
import type { SokoBotVersion } from "./types.js";

export const cmoV36: SokoBotVersion = {
  ...cmoV35,
  id: "cmo-v36",
  name: "cmo-v36 · Offer results",
  createdAt: "2026-12-12",
  summary:
    "Cuso compares the sales, leads, signups and clicks each post brought in.",
  whatsNew: ["See which posts brought customers to your offer."],
  releaseNote: "I track each offer link and use the results to plan next week.",
  outcomeMeasurement: true,
};
