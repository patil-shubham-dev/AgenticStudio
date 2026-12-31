"use strict";

const words = (value) => String(value ?? "").toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) ?? [];

/** Metadata-only skill index. Full SKILL.md bodies are intentionally never read here. */
function indexSkills(entries) {
  const seen = new Set();
  return (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    const skill = entry && typeof entry === "object" ? entry : {};
    const name = typeof skill.name === "string" ? skill.name.trim() : "";
    if (!name || seen.has(name.toLowerCase()) || skill.enabled === false) return [];
    seen.add(name.toLowerCase());
    const description = typeof skill.description === "string" ? skill.description.trim() : "";
    return [{ name, description, path: typeof skill.path === "string" ? skill.path : null, scope: skill.scope ?? null,
      userInvocable: skill.userInvocable !== false, modelInvocable: skill.modelInvocable !== false,
      terms: new Set(words(`${name} ${description}`)) }];
  });
}

function selectSkills(index, query, { limit = 3 } = {}) {
  const wanted = new Set(words(query));
  return (Array.isArray(index) ? index : []).map((skill, order) => {
    const overlap = [...(skill.terms ?? [])].filter((term) => wanted.has(term)).length;
    const nameMatch = wanted.has(String(skill.name).toLowerCase()) ? 2 : 0;
    return { skill, score: overlap + nameMatch, order };
  }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score || a.order - b.order).slice(0, Math.max(0, limit)).map((item) => item.skill);
}

module.exports = { indexSkills, selectSkills };
