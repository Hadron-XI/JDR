// Campagne de TEST — combat contre des gobelins, pour vérifier Rage (Barbare)
// et Inspiration bardique (Barde), phase 24. Pas une vraie campagne jouable :
// à ne pas afficher comme choix "sérieux" côté admin une fois les tests
// terminés. Même principe que campaigns/test-combat-gobelins.js.
//
// `class` référence un id de systems/dnd5e/data/classes.json, `itemId` un id
// de systems/dnd5e/data/equipment.json (ids vérifiés à la création de ce
// fichier). Voir campaigns/_exemple.js pour le schéma complet.

module.exports = {
  id: "test-combat-barbare-barde",
  title: "[TEST] Combat — Barbare/Barde",
  system: "dnd5e",
  synopsis:
    "Scénario de test technique : une bande de gobelins tend une embuscade, sans enjeu narratif, pour vérifier Rage (Barbare) et Inspiration bardique (Barde) en combat dnd5e de bout en bout.",
  intro: `Une clairière encaissée, des gobelins qui surgissent des broussailles. Pas de politesse, pas de mise en contexte : c'est un test de combat.`,
  objective: "Survivre au combat contre les gobelins (ou les mettre en fuite).",
  gmPrompt: `CECI EST UN SCÉNARIO DE TEST TECHNIQUE, PAS UNE VRAIE HISTOIRE.
Dès le premier message (narration d'ouverture ou premier tour joueur), déclenche immédiatement un combat contre 3 gobelins avec la balise [COMBAT DEBUT:goblin:3] — une phrase ou deux de mise en scène suffisent (embuscade dans une clairière), pas de développement narratif, pas de social/exploration avant le combat.
Ne raccourcis ni ne retarde le combat : laisse la machine à états (initiative, tours) se dérouler normalement jusqu'à la victoire, la fuite ou la mort des gobelins, puis termine par [COMBAT FIN].
Encourage activement le Barbare à entrer en rage et le Barde à inspirer un allié plutôt que de systématiquement suggérer l'attaque à l'arme de base.
Pas de rebondissement, pas de PNJ additionnel, pas de deuxième vague — l'objectif est uniquement de vérifier que ces mécaniques de classe fonctionnent.`,
  victoryMessage: "🏆 Combat de test terminé — les gobelins sont vaincus (ou en fuite).",

  pregens: [],

  namedNpcs: [],
};
