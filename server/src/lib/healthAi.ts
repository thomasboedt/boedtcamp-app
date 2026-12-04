// AI health analysis for the client's "Progressie · Gezondheid" screen: a short,
// encouraging advice based on the client's registered measurements and
// completed trainings. Runs server-side only, so no key reaches the browser.

export type HealthAdvice = {
  samenvatting: string;
  tips: string[];
};

type HealthResult = HealthAdvice | { error: string };

export async function analyzeHealth(context: unknown): Promise<HealthResult> {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return { error: "De gezondheidsanalyse is niet ingesteld op de server." };
  }
  const baseUrl = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "");

  const prompt =
    "Hieronder staan de geregistreerde metingen en afgeronde trainingen van een klant van een personal trainer (JSON). " +
    "Maak een korte gezondheidsanalyse: kijk naar trends in gewicht, vetpercentage, spiermassa, buikomtrek, BMI/WHR/WHtR, " +
    "slaap, stress en energie, en naar de trainingsregelmaat, ervaren zwaarte (rpe 0=licht … 4=max), pijnmeldingen en krachtprogressie. " +
    "Geef een kort, positief en concreet advies in het Nederlands (Vlaams, je-vorm, rechtstreeks tegen de klant). " +
    "Geen medische diagnoses; verwijs bij zorgwekkende signalen (bv. herhaaldelijk pijn) vriendelijk naar de trainer of een arts. " +
    "Als er weinig data is, zeg dat eerlijk en moedig aan om regelmatig te meten. " +
    'Geef terug als JSON: {"samenvatting":"2 à 3 zinnen","tips":["max 3 korte, concrete tips"]}. Enkel JSON.\n\n' +
    JSON.stringify(context);

  let res: Response;
  try {
    res = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-sonnet-5-5",
        max_tokens: 800,
        system:
          "Je bent een ervaren Vlaamse personal trainer en leefstijlcoach. Je antwoordt uitsluitend met geldige JSON, zonder uitleg en zonder code-fences.",
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    return { error: "De analyse gaf geen antwoord. Probeer het later opnieuw." };
  }

  if (!res.ok) {
    return { error: `De analyse gaf geen antwoord (fout ${res.status}).` };
  }

  const data = (await res.json()) as { content?: { type: string; text?: string }[] };
  const raw = (data.content || []).map((b) => b.text || "").join("");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < 0) return { error: "De analyse kon niet gelezen worden." };

  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as Partial<HealthAdvice>;
    const samenvatting = String(parsed.samenvatting || "").trim();
    const tips = (Array.isArray(parsed.tips) ? parsed.tips : []).map((t) => String(t).trim()).filter(Boolean).slice(0, 3);
    if (!samenvatting && !tips.length) return { error: "De analyse kon niet gelezen worden." };
    return { samenvatting, tips };
  } catch {
    return { error: "De analyse kon niet gelezen worden." };
  }
}
