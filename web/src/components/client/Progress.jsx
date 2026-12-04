import { useEffect, useState } from "react";
import { api } from "../../lib/api.js";
import TrendChart, { CHART_METRICS, fmt, measurementPoints, shortDate, zone, zoneColor } from "./TrendChart.jsx";

const RANGES = [
  { key: 10, label: "10" },
  { key: 30, label: "30" },
  { key: 0, label: "Alles" },
];

export default function Progress({ onBack }) {
  const [tab, setTab] = useState("kracht");

  return (
    <div style={{ display: "flex", flexDirection: "column", minHeight: "100%" }}>
      <div style={{ flex: "none", display: "flex", alignItems: "center", gap: 10, padding: "8px 18px 12px", borderBottom: "1px solid #e8ebee" }}>
        <button onClick={onBack} aria-label="Terug" style={{ flex: "none", width: 34, height: 34, border: "1px solid #e8ebee", background: "#fff", borderRadius: 10, fontSize: 15, cursor: "pointer", color: "#454e58" }}>
          ‹
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontFamily: "'Exo',sans-serif", fontStyle: "italic", fontWeight: 900, fontSize: 17, color: "#000" }}>Mijn progressie</div>
          <div style={{ fontSize: 11.5, color: "#8b8f94" }}>{tab === "kracht" ? "Gewicht per oefening" : "Metingen doorheen de tijd"}</div>
        </div>
      </div>

      <div style={{ flex: 1, padding: "16px 16px 28px", background: "#f4f6f8" }}>
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            { key: "kracht", label: "Kracht" },
            { key: "gezondheid", label: "Gezondheid" },
          ]}
        />
        <div style={{ marginTop: 14 }}>{tab === "kracht" ? <Strength /> : <Health />}</div>
      </div>
    </div>
  );
}

function Strength() {
  const [exercises, setExercises] = useState(null);
  const [exercise, setExercise] = useState(null);
  const [rows, setRows] = useState([]);
  const [range, setRange] = useState(10);

  useEffect(() => {
    api
      .strengthExercises()
      .then((names) => {
        setExercises(names);
        setExercise(names[0] || null);
      })
      .catch(() => setExercises([]));
  }, []);

  useEffect(() => {
    if (!exercise) {
      setRows([]);
      return;
    }
    let active = true;
    api.strengthProgress(exercise).then((res) => active && setRows(res.rows || []));
    return () => {
      active = false;
    };
  }, [exercise]);

  if (exercises === null) return <Muted text="Laden…" />;

  const sorted = [...exercises].sort((a, b) => a.localeCompare(b, "nl"));
  const all = rows.map((r) => ({ id: r.id, iso: r.dateIso, val: r.val, reps: r.reps }));
  const points = range ? all.slice(-range) : all;
  const best = all.length ? all.reduce((a, b) => (b.val > a.val ? b : a)) : null;
  const first = all[0];
  const last = all[all.length - 1];

  return (
    <>
      <TrendChart
        eyebrow="Kracht"
        options={sorted.map((n) => ({ key: n, label: n }))}
        value={exercise}
        onChange={setExercise}
        points={points}
        unit="kg"
        decimals={undefined}
        subLabel={last?.reps ? `zwaarste set laatste training: ${last.reps} herhalingen` : undefined}
        emptyText={exercises.length ? "Nog geen gewichten voor deze oefening." : "Nog geen oefeningen met gewicht geregistreerd. Voltooi een training om je progressie te zien."}
        footnote="Zwaarste set per afgeronde training."
      />
      {all.length > 0 && <RangePicker value={range} onChange={setRange} />}
      {all.length > 0 && (
        <StatRow
          stats={[
            { label: "Eerste", value: `${fmt(first.val)} kg`, sub: shortDate(first.iso) },
            { label: "Record", value: `${fmt(best.val)} kg`, sub: shortDate(best.iso), accent: true },
            { label: "Verschil", value: signed(last.val - first.val, undefined, "kg"), sub: `${all.length} trainingen` },
          ]}
        />
      )}
    </>
  );
}

function Health() {
  const [history, setHistory] = useState(null);
  const [metricKey, setMetricKey] = useState("weight");
  const [range, setRange] = useState(10);

  useEffect(() => {
    api
      .measurementHistory()
      .then((res) => setHistory(res.rows || []))
      .catch(() => setHistory([]));
  }, []);

  if (history === null) return <Muted text="Laden…" />;

  const metric = CHART_METRICS.find((m) => m.key === metricKey);
  const all = measurementPoints(history, metricKey);
  const points = range ? all.slice(-range) : all;
  const first = all[0];
  const last = all[all.length - 1];
  const z = last && ["bmi", "whr", "whtr"].includes(metricKey) ? zone(metricKey, last.val) : null;
  const unit = metric.unit ? ` ${metric.unit}` : "";

  return (
    <>
      <TrendChart
        eyebrow="Gezondheid"
        options={CHART_METRICS}
        value={metricKey}
        onChange={setMetricKey}
        points={points}
        unit={metric.unit}
        decimals={metric.decimals}
        valueColor={z && z.color !== "neutral" ? zoneColor[z.color] : undefined}
        subLabel={z?.label}
        emptyText={`Nog geen metingen voor ${metric.label.toLowerCase()}.`}
        footnote="BMI en verhoudingen worden automatisch berekend."
      />
      {all.length > 0 && <RangePicker value={range} onChange={setRange} />}
      {all.length > 0 && (
        <StatRow
          stats={[
            { label: "Eerste", value: fmt(first.val, metric.decimals) + unit, sub: shortDate(first.iso) },
            { label: "Laatste", value: fmt(last.val, metric.decimals) + unit, sub: shortDate(last.iso), accent: true },
            { label: "Verschil", value: signed(last.val - first.val, metric.decimals, metric.unit), sub: `${all.length} metingen` },
          ]}
        />
      )}
      <HealthAdvice fingerprint={history.length ? `${history.length}:${history[history.length - 1].dateIso}:${history[history.length - 1].updatedAt || ""}` : "0"} />
    </>
  );
}

// AI health analysis based on the client's measurements and completed
// trainings. Cached for the browser session (per data snapshot) so flipping
// between tabs doesn't trigger a new analysis every time.
function HealthAdvice({ fingerprint }) {
  const cacheKey = `bc-health-advice:${fingerprint}`;
  const [state, setState] = useState(() => {
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) return { status: "done", ...JSON.parse(cached) };
    } catch {}
    return { status: "loading" };
  });
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (nonce === 0) {
      try {
        const cached = sessionStorage.getItem(cacheKey);
        if (cached) {
          setState({ status: "done", ...JSON.parse(cached) });
          return;
        }
      } catch {}
    }
    let active = true;
    setState({ status: "loading" });
    api
      .healthAdvice()
      .then((res) => {
        if (!active) return;
        const value = { advice: res.advice, reason: res.reason || "" };
        try {
          sessionStorage.setItem(cacheKey, JSON.stringify(value));
        } catch {}
        setState({ status: "done", ...value });
      })
      .catch((err) => active && setState({ status: "error", error: err?.message || "De analyse lukte niet." }));
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey, nonce]);

  const { advice } = state;

  return (
    <div style={{ marginTop: 14, background: "#fff", border: "1.5px solid #e8ebee", borderRadius: 16, padding: "14px 16px 16px" }}>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span aria-hidden style={{ flex: "none", width: 28, height: 28, borderRadius: 9, background: "linear-gradient(135deg,#2c9dfd,#1f5dc4)", color: "#fff", display: "grid", placeItems: "center", fontSize: 14 }}>
          ✦
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 10, letterSpacing: ".12em", textTransform: "uppercase", color: "#8b8f94" }}>AI-analyse</div>
          <div style={{ fontFamily: "'Exo',sans-serif", fontStyle: "italic", fontWeight: 900, fontSize: 15, color: "#000" }}>Jouw gezondheidsadvies</div>
        </div>
        {state.status !== "loading" && (
          <button
            onClick={() => setNonce((n) => n + 1)}
            aria-label="Analyse vernieuwen"
            style={{ flex: "none", height: 30, padding: "0 10px", border: "1.5px solid #e8ebee", background: "#fff", borderRadius: 999, fontSize: 12, fontWeight: 600, color: "#454e58", cursor: "pointer" }}
          >
            ↻ Vernieuw
          </button>
        )}
      </div>

      <div style={{ marginTop: 12, fontSize: 13.5, lineHeight: 1.5, color: "#2b3138" }}>
        {state.status === "loading" && <span style={{ color: "#8b8f94" }}>Je metingen en trainingen worden geanalyseerd…</span>}
        {state.status === "error" && <span style={{ color: "#b4442c" }}>{state.error}</span>}
        {state.status === "done" && !advice && <span style={{ color: "#8b8f94" }}>{state.reason || "Nog niet genoeg gegevens voor een analyse."}</span>}
        {state.status === "done" && advice && (
          <>
            {advice.samenvatting && <p style={{ margin: 0 }}>{advice.samenvatting}</p>}
            {advice.tips?.length > 0 && (
              <ul style={{ margin: "10px 0 0", padding: 0, listStyle: "none", display: "grid", gap: 6 }}>
                {advice.tips.map((t, i) => (
                  <li key={i} style={{ display: "flex", gap: 8 }}>
                    <span style={{ flex: "none", color: "#1f5dc4", fontWeight: 900 }}>›</span>
                    <span>{t}</span>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
      <div style={{ marginTop: 12, fontSize: 10.5, color: "#8b8f94" }}>Gebaseerd op je geregistreerde metingen en trainingen. Dit is geen medisch advies.</div>
    </div>
  );
}

function signed(diff, decimals, unit) {
  const u = unit ? ` ${unit}` : "";
  if (diff === 0) return `0${u}`;
  return `${diff > 0 ? "+" : "−"}${fmt(Math.abs(diff), decimals)}${u}`;
}

function Segmented({ value, onChange, options }) {
  return (
    <div style={{ display: "flex", gap: 4, padding: 4, background: "#fff", border: "1.5px solid #e8ebee", borderRadius: 14 }}>
      {options.map((o) => {
        const active = o.key === value;
        return (
          <button
            key={o.key}
            onClick={() => onChange(o.key)}
            style={{
              flex: 1,
              height: 40,
              border: 0,
              borderRadius: 10,
              cursor: "pointer",
              fontSize: 14,
              fontWeight: 700,
              background: active ? "linear-gradient(135deg,#2c9dfd,#1f5dc4)" : "transparent",
              color: active ? "#fff" : "#454e58",
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function RangePicker({ value, onChange }) {
  return (
    <div style={{ display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, marginTop: 10 }}>
      <span style={{ fontSize: 11.5, color: "#8b8f94", marginRight: 2 }}>Toon laatste</span>
      {RANGES.map((r) => {
        const active = r.key === value;
        return (
          <button
            key={r.key}
            onClick={() => onChange(r.key)}
            style={{
              padding: "5px 11px",
              borderRadius: 999,
              fontSize: 12,
              fontWeight: 600,
              cursor: "pointer",
              border: "1.5px solid " + (active ? "#1f5dc4" : "#e8ebee"),
              background: active ? "#1f5dc4" : "#fff",
              color: active ? "#fff" : "#454e58",
            }}
          >
            {r.label}
          </button>
        );
      })}
    </div>
  );
}

function StatRow({ stats }) {
  return (
    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginTop: 12 }}>
      {stats.map((s) => (
        <div key={s.label} style={{ background: "#fff", border: "1.5px solid #e8ebee", borderRadius: 14, padding: "12px 12px" }}>
          <div style={{ fontSize: 10, letterSpacing: ".12em", textTransform: "uppercase", color: "#8b8f94" }}>{s.label}</div>
          <div style={{ fontFamily: "'Exo',sans-serif", fontStyle: "italic", fontWeight: 900, fontSize: 18, marginTop: 5, color: s.accent ? "#1f5dc4" : "#000", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {s.value}
          </div>
          <div style={{ fontSize: 10.5, color: "#8b8f94", marginTop: 2 }}>{s.sub}</div>
        </div>
      ))}
    </div>
  );
}

function Muted({ text }) {
  return <div style={{ padding: "30px 0", textAlign: "center", color: "#8b8f94", fontSize: 13 }}>{text}</div>;
}
