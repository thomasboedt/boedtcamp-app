import { useEffect, useState } from "react";
import { api } from "../../lib/api.js";
import Modal, { fieldLabel, inputStyle } from "./Modal.jsx";
import Button from "../../ds/Button.jsx";

const FIELDS = [
  { key: "weight", label: "Gewicht", unit: "kg" },
  { key: "height", label: "Lengte", unit: "cm" },
  { key: "fat", label: "Vetpercentage", unit: "%" },
  { key: "muscle", label: "Spiermassa", unit: "kg" },
  { key: "water", label: "Lichaamsvocht", unit: "%" },
  { key: "visceral", label: "Visceraal vet", unit: "niveau", int: true },
  { key: "waist", label: "Middelomtrek", unit: "cm" },
  { key: "hip", label: "Heupomtrek", unit: "cm" },
  { key: "stress", label: "Stress", unit: "1–10", int: true },
  { key: "sleep", label: "Slaapgevoel", unit: "1–10", int: true },
  { key: "energy", label: "Energieniveau", unit: "1–10", int: true },
];

function localToday() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

const toText = (v) => (v === null || v === undefined ? "" : String(v).replace(".", ","));

function parse(text, int) {
  const t = String(text).trim().replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  if (!Number.isFinite(n)) return NaN;
  return int ? Math.round(n) : n;
}

// Lets the trainer register (or correct) a client's measurement for any date
// up to today. Picking a date that already has a registration pre-fills it.
export default function MeasurementForm({ clientId, initialDate, onClose, onSaved }) {
  const today = localToday();
  const [dateIso, setDateIso] = useState(initialDate || today);
  const [values, setValues] = useState({});
  const [exists, setExists] = useState(false);
  const [fallbackHeight, setFallbackHeight] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateIso)) return;
    let cancelled = false;
    setLoading(true);
    setError("");
    api
      .clientMeasurementDay(clientId, dateIso)
      .then((res) => {
        if (cancelled) return;
        const m = res.measurement;
        setExists(!!m);
        setValues(Object.fromEntries(FIELDS.map((f) => [f.key, toText(m ? m[f.key] : null)])));
        setFallbackHeight(res.fallbackHeight);
      })
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [clientId, dateIso]);

  async function submit(e) {
    e.preventDefault();
    if (dateIso > today) {
      setError("Een meting kan niet in de toekomst liggen.");
      return;
    }
    const body = { dateIso };
    for (const f of FIELDS) {
      const v = parse(values[f.key] ?? "", f.int);
      if (Number.isNaN(v)) {
        setError(`${f.label}: geef een geldig getal in.`);
        return;
      }
      body[f.key] = v;
    }
    if (!exists && FIELDS.every((f) => body[f.key] === null)) {
      setError("Vul minstens één waarde in.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      await api.saveClientMeasurement(clientId, body);
      onSaved();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title={exists ? "Meting aanpassen" : "Meting invoeren"} onClose={onClose} width={560}>
      <form onSubmit={submit} style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div>
          <div style={fieldLabel}>Datum</div>
          <input type="date" value={dateIso} max={today} onChange={(e) => setDateIso(e.target.value)} style={inputStyle} required />
          <div style={{ fontSize: 12, color: "#8b8f94", marginTop: 6 }}>
            {loading ? "Laden…" : exists ? "Er is al een registratie voor deze dag — je past ze aan." : "Nog geen registratie voor deze dag."}
          </div>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3,1fr)", gap: 12, opacity: loading ? 0.5 : 1 }}>
          {FIELDS.map((f) => (
            <label key={f.key} style={{ display: "block" }}>
              <div style={{ ...fieldLabel, fontSize: 10, marginBottom: 4 }}>
                {f.label} <span style={{ textTransform: "none", letterSpacing: 0 }}>({f.unit})</span>
              </div>
              <input
                inputMode="decimal"
                value={values[f.key] ?? ""}
                disabled={loading}
                placeholder={f.key === "height" && fallbackHeight ? `laatst ${toText(fallbackHeight)}` : ""}
                onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
                style={{ ...inputStyle, height: 40, fontSize: 14 }}
              />
            </label>
          ))}
        </div>
        {error && <div style={{ fontSize: 13, color: "#c9463c" }}>{error}</div>}
        <div style={{ display: "flex", gap: 10, justifyContent: "flex-end" }}>
          <Button variant="ghost" onClick={onClose}>
            Annuleren
          </Button>
          <Button variant="dark" type="submit" disabled={busy || loading}>
            {busy ? "Opslaan…" : "Opslaan"}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
