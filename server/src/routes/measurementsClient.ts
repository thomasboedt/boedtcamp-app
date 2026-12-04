import { Router } from "express";
import { prisma } from "../db";
import { requireClient } from "../middleware/auth";
import { deriveMeasCalc, measurementInput } from "../lib/measurements";
import { analyzeHealth } from "../lib/healthAi";

const router = Router();
router.use(requireClient);

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function withCalc(m: { weight: number | null; height: number | null; waist: number | null; hip: number | null } | null) {
  if (!m) return { measurement: null, calc: deriveMeasCalc({}) };
  return { measurement: m, calc: deriveMeasCalc(m) };
}

// The date's own registration, plus (when nothing is registered yet for this
// date) the most recently known height — the client shouldn't have to
// re-enter their height every single day.
router.get("/measurements/day", async (req, res) => {
  const dateIso = String(req.query.date || "");
  if (!ISO_DATE.test(dateIso)) {
    res.status(400).json({ error: "Ongeldige datum." });
    return;
  }
  const existing = await prisma.measurement.findUnique({ where: { clientId_dateIso: { clientId: req.clientId!, dateIso } } });
  if (existing) {
    res.json(withCalc(existing));
    return;
  }
  const latest = await prisma.measurement.findFirst({
    where: { clientId: req.clientId!, dateIso: { lt: dateIso }, height: { not: null } },
    orderBy: { dateIso: "desc" },
  });
  res.json({ measurement: null, fallbackHeight: latest?.height ?? null, calc: deriveMeasCalc({}) });
});

// The most recently registered measurement (any date), used for the small
// BMI/WHR/WHtR teaser cards on the kies screen — those should reflect the
// client's last-known numbers, not just whatever (usually nothing) is filled
// in for today.
router.get("/measurements/latest", async (req, res) => {
  const latest = await prisma.measurement.findFirst({
    where: { clientId: req.clientId! },
    orderBy: { dateIso: "desc" },
  });
  res.json(withCalc(latest));
});

// The client's most recent registrations (oldest first), each with its
// derived BMI/WHR/WHtR, feeding the "verloop" chart on the metingen screen.
router.get("/measurements/history", async (req, res) => {
  const rows = await prisma.measurement.findMany({
    where: { clientId: req.clientId! },
    orderBy: { dateIso: "desc" },
    take: 60,
  });
  // Also the latest height from before this window, in case the oldest rows lack one.
  const earlier = rows.length
    ? await prisma.measurement.findFirst({
        where: { clientId: req.clientId!, dateIso: { lt: rows[rows.length - 1].dateIso }, height: { not: null } },
        orderBy: { dateIso: "desc" },
      })
    : null;
  // Height is usually only entered once, so carry the last known height
  // forward when deriving BMI/WHtR for later days that didn't re-enter it.
  let lastHeight: number | null = earlier?.height ?? null;
  const withDerived = rows.reverse().map((r) => {
    if (r.height) lastHeight = r.height;
    return { ...r, ...deriveMeasCalc({ ...r, height: r.height || lastHeight }) };
  });
  res.json({ rows: withDerived });
});

// Partial upsert: only the fields present in the body are written, so saving
// one field on blur never clobbers the others already registered that day.
router.patch("/measurements", async (req, res) => {
  const parsed = measurementInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Ongeldige invoer." });
    return;
  }
  const { dateIso, ...fields } = parsed.data;
  const updated = await prisma.measurement.upsert({
    where: { clientId_dateIso: { clientId: req.clientId!, dateIso } },
    update: fields,
    create: { clientId: req.clientId!, dateIso, ...fields },
  });
  res.json(withCalc(updated));
});

// AI health analysis shown under the charts on "Progressie · Gezondheid":
// combines the client's recent measurements with their completed trainings.
router.get("/health-advice", async (req, res) => {
  const clientId = req.clientId!;
  const [client, measurements, sessions] = await Promise.all([
    prisma.client.findUnique({ where: { id: clientId }, select: { geboortejaar: true, focus: true, freq: true } }),
    prisma.measurement.findMany({ where: { clientId }, orderBy: { dateIso: "desc" }, take: 20 }),
    prisma.session.findMany({
      where: { clientId, afgerondOp: { not: null } },
      orderBy: { afgerondOp: "desc" },
      take: 30,
      include: { day: { select: { titel: true } }, setLogs: { where: { afgevinkt: true } } },
    }),
  ]);

  if (!measurements.length && !sessions.length) {
    res.json({ advice: null, reason: "Nog geen metingen of trainingen om te analyseren." });
    return;
  }

  let lastHeight: number | null = null;
  const meas = measurements.reverse().map((m) => {
    if (m.height) lastHeight = m.height;
    const calc = deriveMeasCalc({ ...m, height: m.height || lastHeight });
    const row: Record<string, unknown> = { datum: m.dateIso };
    for (const k of ["weight", "fat", "muscle", "water", "visceral", "waist", "hip", "stress", "sleep", "energy"] as const) {
      if (m[k] != null) row[k] = m[k];
    }
    if (calc.bmi) row.bmi = calc.bmi;
    if (calc.whr) row.whr = calc.whr;
    if (calc.whtr) row.whtr = calc.whtr;
    return row;
  });

  const isoOf = (d: Date) => d.toISOString().slice(0, 10);
  const chronological = [...sessions].reverse();
  const trainings = chronological.map((s) => {
    const volume = s.setLogs.reduce((a, l) => a + (l.unit === "kg" && l.gewichtKg ? l.gewichtKg * (l.reps || 0) : 0), 0);
    return {
      datum: isoOf(s.afgerondOp!),
      training: s.day.titel,
      sets: s.setLogs.length,
      volumeKg: Math.round(volume),
      ...(s.rpe != null ? { rpe: s.rpe } : {}),
      ...(s.pijn ? { pijn: true } : {}),
      ...(s.opmerking ? { opmerking: s.opmerking.slice(0, 200) } : {}),
    };
  });

  // Strength trend per exercise: heaviest set in the first vs last session it appeared in.
  const perExercise = new Map<string, { eerste: number; laatste: number; keer: number }>();
  for (const s of chronological) {
    const best = new Map<string, number>();
    for (const l of s.setLogs) {
      if (l.unit !== "kg" || !l.gewichtKg) continue;
      best.set(l.oefeningNaam, Math.max(best.get(l.oefeningNaam) ?? 0, l.gewichtKg));
    }
    for (const [naam, kg] of best) {
      const e = perExercise.get(naam);
      if (!e) perExercise.set(naam, { eerste: kg, laatste: kg, keer: 1 });
      else perExercise.set(naam, { ...e, laatste: kg, keer: e.keer + 1 });
    }
  }
  const kracht = [...perExercise.entries()]
    .sort((a, b) => b[1].keer - a[1].keer)
    .slice(0, 8)
    .map(([oefening, v]) => ({ oefening, ...v }));

  const result = await analyzeHealth({
    vandaag: isoOf(new Date()),
    klant: {
      ...(client?.geboortejaar ? { geboortejaar: client.geboortejaar } : {}),
      ...(client?.focus ? { focus: client.focus } : {}),
      ...(client?.freq ? { geplandeFrequentie: client.freq } : {}),
    },
    eenheden: { weight: "kg", fat: "%", muscle: "kg", water: "%", waist: "cm", hip: "cm", stress: "1-10 (10 = veel stress)", sleep: "1-10 (10 = goed uitgerust)", energy: "1-10" },
    metingen: meas,
    trainingen: trainings,
    krachtprogressie: kracht,
  });

  if ("error" in result) {
    res.status(502).json({ error: result.error });
    return;
  }
  res.json({ advice: result, basis: { metingen: meas.length, trainingen: trainings.length } });
});

export default router;
