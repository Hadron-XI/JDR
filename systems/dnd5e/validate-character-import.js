// Validation du format JSON pivot d'import de personnage (voir
// docs/adr/systemes_jeu_multiples/02-phase-2-personnages.md). Écrit à la
// main, sans dépendance npm — cohérent avec le reste du projet.

const data = require("./data");

const ABILITY_KEYS = ["str", "dex", "con", "int", "wis", "cha"];

/**
 * Valide un personnage au format JSON pivot d'import.
 * @returns {{ valid: boolean, errors: string[] }} messages en français, prêts à afficher côté admin.
 */
function validateCharacterImport(character) {
  const errors = [];
  if (!character || typeof character !== "object") {
    return { valid: false, errors: ["Le personnage doit être un objet JSON."] };
  }

  for (const field of ["name", "class", "level", "abilityScores"]) {
    if (character[field] === undefined || character[field] === null) {
      errors.push(`Champ obligatoire manquant : "${field}".`);
    }
  }
  if (!character.hitPoints || character.hitPoints.max === undefined || character.hitPoints.max === null) {
    errors.push(`Champ obligatoire manquant : "hitPoints.max".`);
  }

  if (character.class !== undefined && character.class !== null) {
    const classes = data.get("classes");
    if (!classes[character.class]) {
      errors.push(`Classe inconnue : "${character.class}".`);
    }
  }

  if (character.level !== undefined && character.level !== null) {
    if (!Number.isInteger(character.level) || character.level < 1 || character.level > 20) {
      errors.push(`Niveau invalide : "${character.level}" (doit être un entier entre 1 et 20).`);
    }
  }

  if (character.abilityScores && typeof character.abilityScores === "object") {
    for (const key of ABILITY_KEYS) {
      const score = character.abilityScores[key];
      if (score === undefined) {
        errors.push(`Score de caractéristique manquant : "${key}".`);
        continue;
      }
      if (!Number.isInteger(score) || score < 1 || score > 30) {
        errors.push(`Score de caractéristique invalide pour "${key}" : ${score} (doit être un entier entre 1 et 30).`);
      }
    }
  }

  if (Array.isArray(character.equipment)) {
    const equipment = data.get("equipment");
    const magicItems = data.get("magicItems");
    for (const entry of character.equipment) {
      const itemId = entry && entry.itemId;
      if (!itemId || (!equipment[itemId] && !magicItems[itemId])) {
        errors.push(`Objet d'équipement inconnu : "${itemId}".`);
      }
    }
  }

  if (Array.isArray(character.spellsKnown)) {
    const spells = data.get("spells");
    for (const spellId of character.spellsKnown) {
      if (!spells[spellId]) {
        errors.push(`Sort inconnu : "${spellId}".`);
      }
    }
  }

  // backgroundId/skillProficiencies : optionnels, absents des personnages
  // importés/préconstruits historiques (traités comme sans maîtrise, voir
  // docs/adr/creations-et-niveaux/05-phase-5-moteur-jets-competence.md).
  if (character.backgroundId !== undefined && character.backgroundId !== null) {
    const backgrounds = data.get("backgrounds");
    if (!backgrounds[character.backgroundId]) {
      errors.push(`Historique (background) inconnu : "${character.backgroundId}".`);
    }
  }

  if (Array.isArray(character.skillProficiencies)) {
    const skills = data.get("skills");
    for (const skillId of character.skillProficiencies) {
      if (!skills[skillId]) {
        errors.push(`Compétence inconnue : "${skillId}".`);
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

module.exports = { validateCharacterImport };
