/**
 * 4 realistic optical prescription showcase samples (all fictional patients & prescribers).
 */

import type { VisionRx } from "./model.d.ts";

export interface ShowcaseSample {
  id: string;
  title: string;
  description: string;
  model: VisionRx;
}

export const SAMPLES: ShowcaseSample[] = [
  {
    id: "progressive-prism",
    title: "Progressive Eyeglasses with Astigmatism & Vertical Prism",
    description:
      "Myopia + astigmatism + +2.25 reading add + 1.50Δ base-up OD / 1.50Δ base-down OS + monocular PD + high-index AR note.",
    model: {
      patient: {
        family: "Vance",
        given: ["Eleanor", "M."],
        birthDate: "1968-11-04",
      },
      prescriber: {
        family: "Okafor",
        given: ["Chidi"],
        qualification: "OD",
        npi: "1000000012",
      },
      dateWritten: "2026-03-15",
      expires: "2028-03-15",
      pdRightMm: 31.5,
      pdLeftMm: 32.0,
      lensSpecifications: [
        {
          product: "lens",
          eye: "right",
          sphere: -3.25,
          cylinder: -1.25,
          axis: 175,
          add: 2.25,
          prism: [{ amount: 1.5, base: "up" }],
          note: "High-index 1.67, anti-reflective, photochromic progressive",
        },
        {
          product: "lens",
          eye: "left",
          sphere: -2.75,
          cylinder: -0.75,
          axis: 10,
          add: 2.25,
          prism: [{ amount: 1.5, base: "down" }],
          note: "High-index 1.67, anti-reflective, photochromic progressive",
        },
      ],
    },
  },
  {
    id: "toric-contacts",
    title: "Daily Toric Contact Lenses (OD/OS)",
    description:
      "Daily disposable toric soft contact lenses with cylinder, axis, 8.50 mm base curve, 14.5 mm diameter, and brand.",
    model: {
      patient: {
        family: "Alvarez",
        given: ["Mateo"],
        birthDate: "1996-07-22",
      },
      prescriber: {
        family: "Lindholm",
        given: ["Astrid"],
        qualification: "OD",
        npi: "1000000020",
      },
      dateWritten: "2026-04-02",
      expires: "2027-04-02",
      lensSpecifications: [
        {
          product: "contact",
          eye: "right",
          sphere: -2.5,
          cylinder: -1.25,
          axis: 180,
          backCurve: 8.5,
          diameter: 14.5,
          duration: { value: 1, unit: "d" },
          color: "Visibility tint",
          brand: "Acuvue Oasys 1-Day for Astigmatism",
        },
        {
          product: "contact",
          eye: "left",
          sphere: -2.0,
          cylinder: -0.75,
          axis: 170,
          backCurve: 8.5,
          diameter: 14.5,
          duration: { value: 1, unit: "d" },
          color: "Visibility tint",
          brand: "Acuvue Oasys 1-Day for Astigmatism",
        },
      ],
    },
  },
  {
    id: "simple-myopia",
    title: "Single-Vision Myopia Glasses",
    description:
      "Ultra-compact single-vision distance eyeglasses demonstrating minimal SHA-256 card size.",
    model: {
      patient: {
        family: "Chen",
        given: ["Maya"],
        birthDate: "1994-06-18",
      },
      prescriber: {
        family: "Patel",
        given: ["Sonia"],
        qualification: "OD",
      },
      dateWritten: "2026-04-10",
      pdMm: 63.0,
      lensSpecifications: [
        {
          product: "lens",
          eye: "right",
          sphere: -2.25,
        },
        {
          product: "lens",
          eye: "left",
          sphere: -2.5,
        },
      ],
    },
  },
  {
    id: "glasses-plus-contacts",
    title: "Dual Prescription (Glasses + Multifocal Contacts)",
    description:
      "Complete backup eyeglasses and monthly multifocal contact lens prescriptions carried in a single QR code.",
    model: {
      patient: {
        family: "Kowalski",
        given: ["Hannah"],
        birthDate: "1977-02-19",
      },
      prescriber: {
        family: "Nakamura",
        given: ["Kenji"],
        qualification: "MD",
        npi: "1000000038",
      },
      dateWritten: "2026-04-18",
      expires: "2027-04-18",
      pdMm: 62.5,
      lensSpecifications: [
        {
          product: "lens",
          eye: "right",
          sphere: -1.75,
          cylinder: -0.5,
          axis: 90,
          add: 1.5,
          note: "Polycarbonate AR progressive",
        },
        {
          product: "lens",
          eye: "left",
          sphere: -1.5,
          cylinder: -0.5,
          axis: 85,
          add: 1.5,
          note: "Polycarbonate AR progressive",
        },
        {
          product: "contact",
          eye: "right",
          power: -1.75,
          add: 1.5,
          backCurve: 8.6,
          diameter: 14.0,
          duration: { value: 1, unit: "mo" },
          brand: "Biofinity Multifocal",
          note: "D-lens (distance center)",
        },
        {
          product: "contact",
          eye: "left",
          power: -1.5,
          add: 1.5,
          backCurve: 8.6,
          diameter: 14.0,
          duration: { value: 1, unit: "mo" },
          brand: "Biofinity Multifocal",
          note: "N-lens (near center)",
        },
      ],
    },
  },
];

export const SAMPLE_BY_ID: Record<string, ShowcaseSample> = Object.fromEntries(
  SAMPLES.map((s) => [s.id, s]),
);
