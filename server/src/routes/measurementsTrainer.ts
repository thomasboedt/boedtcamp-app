import { Router } from "express";
import { prisma } from "../db";
import { requireTrainer } from "../middleware/auth";
import { isoAdd, isoToday } from "../lib/date";
import { deriveMeasCalc, measZone, measurementInput } from "../lib/measurements";

const router = Router();
router.use(requireTrainer);

const NL_DATE = (iso: string) => {
  const d = new Date(iso + "T12:00:00");
  return d.toLocaleDateString("nl-BE", { day: "numeric", month: "short" });
};

function fmt(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return v.toLocaleString("nl-BE", { minimumFractionDigits: 0, maximumFractionDigits: digits });
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const MEAS_FIELDS = ["weight", "height", "fat", "muscle", "water", "visceral", "waist", "hip", "stress", "sleep", "energy"] as const;

// A row only counts as a registration when at least one value is filled in —
// the client app can leave behind empty rows for days it was merely opened.
const HAS_DATA = {
  OR: [
    { weight: { not: null } },
    { height: { not: null } },
    { fat: { not: null } },
    { muscle: { not: null } },
    { water: { not: null } },
    { visceral: { not: null } },
    { waist: { not: null } },
    { hip: { not: null } },
    { stress: { not: null } },
    { sleep: { not: null } },
    { energy: { not: null } },
  ],
};

router.get("/clients/:id/measurements", async (req, res) => {
  const clientId = req.params.id;
  const today = isoToday();
  const since = isoAdd(today, -30);

  const rows = await prisma.measurement.findMany({
    where: { clientId, dateIso: { gte: since, lte: today }, ...HAS_DATA },
    orderBy: { dateIso: "asc" },
  });

  // The table shows the last 14 actual registrations, however far back they go.
  const recent = (
    await prisma.measurement.findMany({
      where: { clientId, ...HAS_DATA },
      orderBy: { dateIso: "desc" },
      take: 14,
    })
  ).reverse();

  if (!recent.length) {
    res.json({ latestDate: null, seriesCount: 0, kpis: [], series: {}, feel: [], rows: [] });
    return;
  }

  // Height is usually entered only once, so carry the last known height
  // forward when deriving BMI / WHtR for later registrations without one.
  const earliest = [rows[0], recent[0]].filter(Boolean).map((r) => r!.dateIso).sort()[0];
  const earlierHeight = await prisma.measurement.findFirst({
    where: { clientId, dateIso: { lt: earliest }, height: { not: null } },
    orderBy: { dateIso: "desc" },
  });
  const heights = [...(earlierHeight ? [earlierHeight] : []), ...rows, ...recent]
    .filter((r) => r.height)
    .sort((x, y) => x.dateIso.localeCompare(y.dateIso));
  const heightAt = (iso: string) => {
    let h: number | null = null;
    for (const r of heights) {
      if (r.dateIso > iso) break;
      h = r.height;
    }
    return h;
  };
  const withHeight = (list: typeof rows): typeof rows =>
    list.map((r) => ({ ...r, height: r.height || heightAt(r.dateIso) }));
  const rowsH = withHeight(rows);
  const recentH = withHeight(recent);

  // "Laatste meting" always reflects the most recent registration; deltas are
  // only shown when there are at least two registrations in the last 30 days.
  const last = recentH[recentH.length - 1];
  const first = rowsH.length >= 2 && rowsH[rowsH.length - 1].dateIso === last.dateIso ? rowsH[0] : last;
  const firstCalc = deriveMeasCalc(first);
  const lastCalc = deriveMeasCalc(last);

  const delta = (a: number | null, b: number | null, unit: string, digits = 1) => {
    if (first === last || a === null || a === undefined || b === null || b === undefined) return "";
    const d = Math.round((b - a) * Math.pow(10, digits)) / Math.pow(10, digits);
    return `${d > 0 ? "+" : ""}${fmt(d, digits)} ${unit} in 30 dagen`;
  };

  const kpis = [
    { label: "Gewicht", value: last.weight ? `${fmt(last.weight)} kg` : "—", sub: delta(first.weight, last.weight, "kg") },
    { label: "Vetpercentage", value: last.fat ? `${fmt(last.fat)} %` : "—", sub: delta(first.fat, last.fat, "%") },
    { label: "Spiermassa", value: last.muscle ? `${fmt(last.muscle)} kg` : "—", sub: delta(first.muscle, last.muscle, "kg") },
    { label: "BMI", value: lastCalc.bmi ? fmt(lastCalc.bmi) : "—", sub: measZone("bmi", lastCalc.bmi).label },
    { label: "Visceraal vet", value: last.visceral ?? "—", sub: last.visceral && last.visceral > 12 ? "opvolgen" : "binnen bereik" },
    { label: "Middel / heup", value: lastCalc.whr ? fmt(lastCalc.whr, 2) : "—", sub: measZone("whr", lastCalc.whr).label },
    { label: "Middel / lengte", value: lastCalc.whtr ? fmt(lastCalc.whtr, 2) : "—", sub: measZone("whtr", lastCalc.whtr).label },
    { label: "Lichaamsvocht", value: last.water ? `${fmt(last.water)} %` : "—", sub: delta(first.water, last.water, "%") },
  ];

  const series: Record<string, { iso: string; label: string; val: number }[]> = {};
  (["weight", "fat", "muscle", "water", "waist", "hip"] as const).forEach((key) => {
    series[key] = rows.filter((r) => r[key] !== null).map((r) => ({ iso: r.dateIso, label: NL_DATE(r.dateIso), val: r[key] as number }));
  });
  series.bmi = rowsH.map((r) => ({ iso: r.dateIso, label: NL_DATE(r.dateIso), val: deriveMeasCalc(r).bmi })).filter((r) => r.val);

  const avg = (key: "stress" | "sleep" | "energy") => {
    const vals = rows.map((r) => r[key]).filter((v): v is number => v !== null);
    return vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) / 10 : null;
  };
  const spark = (key: "stress" | "sleep" | "energy") =>
    rows.slice(-14).map((r) => ({ iso: r.dateIso, val: r[key] ?? 0 }));

  const feel = [
    { key: "stress", label: "Stress", value: avg("stress") ?? "—", spark: spark("stress") },
    { key: "sleep", label: "Slaapgevoel", value: avg("sleep") ?? "—", spark: spark("sleep") },
    { key: "energy", label: "Energieniveau", value: avg("energy") ?? "—", spark: spark("energy") },
  ];

  const tableRows = [...recentH]
    .reverse()
    .map((r) => {
      const c = deriveMeasCalc(r);
      return {
        dateIso: r.dateIso,
        dateLabel: r.dateIso.slice(0, 4) === today.slice(0, 4) ? NL_DATE(r.dateIso) : `${NL_DATE(r.dateIso)} ${r.dateIso.slice(0, 4)}`,
        weight: r.weight !== null ? fmt(r.weight) : "—",
        fat: r.fat !== null ? fmt(r.fat) : "—",
        muscle: r.muscle !== null ? fmt(r.muscle) : "—",
        water: r.water !== null ? fmt(r.water) : "—",
        visceral: r.visceral ?? "—",
        waist: r.waist !== null ? fmt(r.waist) : "—",
        hip: r.hip !== null ? fmt(r.hip) : "—",
        bmi: c.bmi ? fmt(c.bmi) : "—",
        bmiZone: measZone("bmi", c.bmi).color,
        whr: c.whr ? fmt(c.whr, 2) : "—",
        whrZone: measZone("whr", c.whr).color,
        whtr: c.whtr ? fmt(c.whtr, 2) : "—",
        whtrZone: measZone("whtr", c.whtr).color,
        feel: `${r.stress ?? "–"} / ${r.sleep ?? "–"} / ${r.energy ?? "–"}`,
      };
    });

  res.json({
    latestDate: NL_DATE(last.dateIso),
    seriesCount: rows.length,
    kpis,
    series,
    feel,
    rows: tableRows,
  });
});

// One day's registration for the trainer's "meting invoeren" form, so picking
// a date that already has data pre-fills it instead of starting blank.
router.get("/clients/:id/measurements/day", async (req, res) => {
  const clientId = req.params.id;
  const dateIso = String(req.query.date || "");
  if (!ISO_DATE.test(dateIso)) {
    res.status(400).json({ error: "Ongeldige datum." });
    return;
  }
  const measurement = await prisma.measurement.findUnique({ where: { clientId_dateIso: { clientId, dateIso } } });
  const latestHeight = measurement?.height
    ? null
    : await prisma.measurement.findFirst({
        where: { clientId, dateIso: { lte: dateIso }, height: { not: null } },
        orderBy: { dateIso: "desc" },
      });
  res.json({ measurement, fallbackHeight: latestHeight?.height ?? null });
});

// The trainer registers (or corrects) a measurement for any past date. The
// form always sends every field, so an emptied field clears that value.
router.put("/clients/:id/measurements", async (req, res) => {
  const clientId = req.params.id;
  const parsed = measurementInput.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || "Ongeldige invoer." });
    return;
  }
  const { dateIso, ...fields } = parsed.data;
  if (dateIso > isoToday()) {
    res.status(400).json({ error: "Een meting kan niet in de toekomst liggen." });
    return;
  }
  const client = await prisma.client.findUnique({ where: { id: clientId }, select: { id: true } });
  if (!client) {
    res.status(404).json({ error: "Klant niet gevonden." });
    return;
  }
  const data = Object.fromEntries(MEAS_FIELDS.map((f) => [f, fields[f] ?? null]));
  if (MEAS_FIELDS.every((f) => data[f] === null)) {
    await prisma.measurement.deleteMany({ where: { clientId, dateIso } });
    res.json({ ok: true, deleted: true });
    return;
  }
  const saved = await prisma.measurement.upsert({
    where: { clientId_dateIso: { clientId, dateIso } },
    update: data,
    create: { clientId, dateIso, ...data },
  });
  res.json({ ok: true, measurement: saved });
});

export default router;
