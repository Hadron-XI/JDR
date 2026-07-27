// Campagne de TEST — combat contre 2 gobelins, pour valider la state machine
// de combat dnd5e (initiative, tours, [CIBLE:...], résolution monstre par
// rules-engine.js) sans se soucier de narration. Pas une vraie campagne
// jouable : à ne pas afficher comme choix "sérieux" côté admin une fois les
// tests terminés.
//
// `class` référence un id de systems/dnd5e/data/classes.json, `itemId` un id
// de systems/dnd5e/data/equipment.json (ids vérifiés à la création de ce
// fichier). Voir campaigns/_exemple.js pour le schéma complet.

module.exports = {
  id: "test-combat-gobelins",
  title: "[TEST] Combat — 2 gobelins",
  system: "dnd5e",
  synopsis:
    "Scénario de test technique : un raid éclair de deux gobelins sur un chemin forestier, sans enjeu narratif, pour vérifier le déroulement d'un combat dnd5e de bout en bout.",
  intro: `Un sentier forestier, deux gobelins qui bondissent des fourrés en braillant. Pas de politesse, pas de mise en contexte : c'est un test de combat.`,
  objective: "Survivre au combat contre les 2 gobelins (ou les mettre en fuite).",
  gmPrompt: `CECI EST UN SCÉNARIO DE TEST TECHNIQUE, PAS UNE VRAIE HISTOIRE.
Dès le premier message (narration d'ouverture ou premier tour joueur), déclenche immédiatement un combat contre 2 gobelins avec la balise [COMBAT DEBUT:goblin:2] — une phrase ou deux de mise en scène suffisent (embuscade sur un chemin), pas de développement narratif, pas de social/exploration avant le combat.
Ne raccourcis ni ne retarde le combat : laisse la machine à états (initiative, tours) se dérouler normalement jusqu'à la victoire, la fuite ou la mort des gobelins, puis termine par [COMBAT FIN].
Pas de rebondissement, pas de PNJ additionnel, pas de deuxième vague — l'objectif est uniquement de vérifier que le combat fonctionne.`,
  victoryMessage: "🏆 Combat de test terminé — les gobelins sont vaincus (ou en fuite).",

  pregens: [
    {
      id: "fighter-test",
      class: "fighter",
      name: "Grondin",
      level: 1,
      abilityScores: { str: 16, dex: 12, con: 14, int: 8, wis: 10, cha: 10 },
      equipment: [
        { itemId: "longsword", quantity: 1, equipped: true },
        { itemId: "shield", quantity: 1, equipped: true },
        { itemId: "chain-mail", quantity: 1, equipped: true },
        { itemId: "handaxe", quantity: 2, equipped: false },
        { itemId: "explorers-pack", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
    {
      id: "rogue-test",
      class: "rogue",
      name: "Sable",
      level: 1,
      abilityScores: { str: 8, dex: 16, con: 13, int: 10, wis: 12, cha: 14 },
      equipment: [
        { itemId: "rapier", quantity: 1, equipped: true },
        { itemId: "shortbow", quantity: 1, equipped: false },
        { itemId: "leather-armor", quantity: 1, equipped: true },
        { itemId: "dagger", quantity: 2, equipped: false },
        { itemId: "burglars-pack", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
    {
      id: "cleric-test",
      class: "cleric",
      name: "Osric",
      level: 1,
      abilityScores: { str: 13, dex: 10, con: 14, int: 8, wis: 16, cha: 12 },
      equipment: [
        { itemId: "mace", quantity: 1, equipped: true },
        { itemId: "scale-mail", quantity: 1, equipped: true },
        { itemId: "shield", quantity: 1, equipped: true },
        { itemId: "priests-pack", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
  ],

  namedNpcs: [],
};
