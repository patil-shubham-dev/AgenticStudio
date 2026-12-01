// First-run status for a core that advertises plain chat (OpenCode): whether
// its program was found, whether the connection is up, what the live catalog
// holds (free / configured / needs-a-key / unavailable), and the one next
// action. Pure so the onboarding card only renders; the facts come from
// Settings › Cores' list row, boot.core and boot.models.
import { cleanErrorReason } from "./action-error-model.mjs";

const text = (value) => (typeof value === "string" ? value.trim() : "");

/** "opencode v2.2.6" / "2.2.6" → "2.2.6"; anything else stays as it was. */
function versionOf(value) {
  const match = /(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/.exec(text(value));
  return match?.[1] ?? text(value);
}

/** The model list's credential states, counted. Models without a state count as unclassified, never as free. */
export function credentialCounts(models) {
  const rows = Array.isArray(models) ? models.filter((row) => row && typeof row === "object") : [];
  const count = (credential) => rows.filter((row) => row.credential === credential).length;
  const free = count("free");
  const configured = count("configured");
  return {
    total: rows.length,
    free,
    configured,
    requiresKey: count("requiresKey"),
    unavailable: count("unavailable"),
    // Every model the bridge could not classify: unknown until the provider list answers.
    unclassified: rows.length - free - configured - count("requiresKey") - count("unavailable"),
    usable: free + configured,
    defaultModel: rows.find((row) => row.isDefault)?.displayName ?? rows[0]?.displayName ?? null,
  };
}

const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What the card says about the catalog: free models are named as free only when the bridge classified them so. */
export function catalogNote(counts) {
  if (!counts.total) return "No models were returned. Add an API key below, or refresh the model list in Settings › Cores.";
  const parts = [];
  if (counts.free) parts.push(`${plural(counts.free, "model")} ${counts.free === 1 ? "works" : "work"} without an API key (free tier)`);
  if (counts.configured) parts.push(`${plural(counts.configured, "model")} use a provider you already configured`);
  if (counts.requiresKey) parts.push(`${plural(counts.requiresKey, "model")} need${counts.requiresKey === 1 ? "s" : ""} an API key`);
  if (counts.unavailable) parts.push(`${plural(counts.unavailable, "free model")} ${counts.unavailable === 1 ? "is" : "are"} unavailable`);
  if (!parts.length) return "These models could not be classified yet. Test the connection or refresh the model list.";
  const sentence = `${parts.join("; ")}.`;
  if (!counts.usable) return `No model can run yet. ${sentence} Add an API key below, or install a provider in OpenCode.`;
  return sentence;
}

/**
 * The setup summary for a plain-chat core.
 * @param {{ core?: object, coreRow?: object|null, models?: object[], connected?: boolean, error?: string, checking?: boolean }} input
 *   coreRow: Settings › Cores' row for this core ({installed, path, version, source}), null while it is not found.
 */
export function coreSetupState({ core, coreRow = null, models = [], connected = false, error = "", checking = false } = {}) {
  const name = text(core?.name) || "OpenCode";
  const counts = credentialCounts(models);
  const version = versionOf(coreRow?.version);
  const path = text(coreRow?.path);
  const installed = coreRow?.installed === true && (!!path || coreRow?.kind === "builtin");
  if (checking) {
    return { state: "checking", name, title: `Checking ${name}…`, facts: [], note: "", testLabel: "Test connection", showTest: false, counts };
  }
  const facts = [];
  if (installed) {
    facts.push({ label: "Program", value: version ? `${name} ${version}` : name });
    if (path) facts.push({ label: "Location", value: path, title: path });
    facts.push({ label: "Models", value: counts.total ? `${counts.total} found` : "None loaded yet" });
  } else {
    facts.push({ label: "Program", value: `${name} was not found` });
    facts.push({ label: "Models", value: "Unavailable until it is installed" });
  }
  if (!connected) {
    const reason = text(error) ? cleanErrorReason(error) : "";
    return {
      state: "disconnected",
      name,
      title: `${name} isn’t connected yet`,
      facts,
      note: reason
        ? `${reason} Test the connection again, or install ${name} from Settings › Cores.`
        : `Install ${name}, or point Settings › Cores at its program, then test the connection.`,
      testLabel: "Test connection",
      showTest: true,
      counts,
    };
  }
  return {
    state: counts.total === 0 ? "no-models" : counts.usable === 0 ? "needs-key" : "ready",
    name,
    title: counts.total === 0 ? `${name} is connected, but no models loaded` : `${name} is ready`,
    facts,
    note: catalogNote(counts),
    testLabel: "Test connection",
    showTest: true,
    counts,
  };
}

/** The message under the Test connection button, from what reconnect answered. */
export function testConnectionOutcome({ core, connected, error, models } = {}) {
  const name = text(core?.name) || "OpenCode";
  const counts = credentialCounts(models);
  if (!connected) {
    const reason = text(error) ? cleanErrorReason(error) : "";
    return { ok: false, message: `${reason ? `${reason} ` : ""}Couldn’t connect. Check that ${name} is installed, then try again.` };
  }
  if (!counts.total) return { ok: true, message: "Connected, but no models were returned. Add an API key or refresh the model list." };
  const free = counts.free ? `, ${counts.free} free` : "";
  return { ok: true, message: `Connected. ${plural(counts.total, "model")} found${free}.` };
}
