// One policy vocabulary for prompt ownership, native prompt suppression and
// skill disclosure. Provider adapters consume the policy; the app never needs
// to know a provider's prompt format.
const idOf = (core) => typeof core === "string" ? core : core?.engine || core?.id || null;

function policyForCore(core) {
  const id = idOf(core);
  return Object.freeze({
    core: id,
    promptOwner: "agentic-studio",
    nativePromptSuppressed: id === "opencode",
    skills: Object.freeze({ catalog: "metadata", load: "on-demand", fullText: "explicit-invocation" }),
  });
}

module.exports = { policyForCore };
