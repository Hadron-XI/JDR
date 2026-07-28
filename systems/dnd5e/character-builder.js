// Validation pure de la création de personnage dnd5e (répartition de
// caractéristiques, budget d'équipement de départ) — voir
// docs/adr/creations-et-niveaux/02-phase-2-fondation-donnees-personnage.md.
// Aucun état de partie ici, réutilisé tel quel par la route serveur de
// création (phase 4) et dupliqué en lecture seule côté client pour
// l'affichage en direct (phase 3).

const data = require("./data");
const startingGold = require("./data/starting-gold.json");

const STANDARD_ARRAY = [15, 14, 13, 12, 10, 8];

// Coût en points d'achat par score final (règle PHB "Achat de points", budget total 27).
const POINT_BUY_COST = { 8: 0, 9: 1, 10: 2, 11: 3, 12: 4, 13: 5, 14: 7, 15: 9 };
const POINT_BUY_BUDGET = 27;

/**
 * Valide une répartition de 6 scores de caractéristique (str/dex/con/int/wis/cha).
 * @param {{str:number,dex:number,con:number,int:number,wis:number,cha:number}} scores
 * @param {"standard"|"pointBuy"} method
 * @returns {{ valid: boolean, errors: string[] }} messages en français, prêts à afficher.
 */
function validateAbilityScores(scores, method) {
  const errors = [];
  const keys = ["str", "dex", "con", "int", "wis", "cha"];

  if (!scores || typeof scores !== "object") {
    return { valid: false, errors: ["Les scores de caractéristique sont manquants."] };
  }
  for (const key of keys) {
    if (!Number.isInteger(scores[key])) {
      errors.push(`Score de caractéristique manquant ou invalide : "${key}".`);
    }
  }
  if (errors.length > 0) return { valid: false, errors };

  const values = keys.map((key) => scores[key]);

  if (method === "standard") {
    const sortedValues = [...values].sort((a, b) => b - a);
    const sortedArray = [...STANDARD_ARRAY].sort((a, b) => b - a);
    if (JSON.stringify(sortedValues) !== JSON.stringify(sortedArray)) {
      errors.push(
        `Les 6 scores doivent être exactement une permutation du tableau standard (${STANDARD_ARRAY.join(", ")}).`,
      );
    }
  } else if (method === "pointBuy") {
    let totalCost = 0;
    for (const key of keys) {
      const score = scores[key];
      if (score < 8 || score > 15) {
        errors.push(`Score invalide pour "${key}" en achat de points : ${score} (doit être entre 8 et 15).`);
        continue;
      }
      totalCost += POINT_BUY_COST[score];
    }
    if (totalCost > POINT_BUY_BUDGET) {
      errors.push(`Budget d'achat de points dépassé : ${totalCost} points utilisés sur ${POINT_BUY_BUDGET}.`);
    }
  } else {
    errors.push(`Méthode de répartition inconnue : "${method}" (attendu : "standard" ou "pointBuy").`);
  }

  return { valid: errors.length === 0, errors };
}

/** Convertit un coût `{ quantity, unit }` d'equipment.json en une valeur gp décimale (1 gp = 10 sp = 100 cp). */
function normalizeCostToGp(cost) {
  const perGp = { cp: 0.01, sp: 0.1, gp: 1 };
  return cost.quantity * (perGp[cost.unit] ?? 0);
}

/**
 * Valide une sélection d'équipement de départ contre le budget d'or de la classe.
 * Ne résout les itemId que dans equipment.json — magic-items.json n'a aucun
 * champ `cost` et n'a jamais fait partie de l'équipement de départ SRD.
 * @returns {{ valid: boolean, totalCost: number, budget: number, errors: string[] }}
 */
function validateEquipmentBudget(itemIds, classId) {
  const errors = [];
  const budget = startingGold[classId];
  if (budget === undefined) {
    return { valid: false, totalCost: 0, budget: 0, errors: [`Classe inconnue pour le budget de départ : "${classId}".`] };
  }

  const equipment = data.get("equipment");
  let totalCost = 0;
  for (const itemId of itemIds || []) {
    const item = equipment[itemId];
    if (!item) {
      errors.push(`Objet non disponible en équipement de départ : "${itemId}".`);
      continue;
    }
    totalCost += normalizeCostToGp(item.cost);
  }

  if (errors.length === 0 && totalCost > budget) {
    errors.push(`Budget d'équipement dépassé : ${totalCost} po utilisés sur ${budget} po.`);
  }

  return { valid: errors.length === 0, totalCost, budget, errors };
}

module.exports = {
  STANDARD_ARRAY,
  POINT_BUY_COST,
  POINT_BUY_BUDGET,
  validateAbilityScores,
  normalizeCostToGp,
  validateEquipmentBudget,
};
