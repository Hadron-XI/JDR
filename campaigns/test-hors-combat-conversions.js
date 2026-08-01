// Campagne de TEST — sans combat, pour vérifier Flexible Casting (Ensorceleur,
// POST /create-spell-slot) et Récupération arcanique (Magicien,
// POST /arcane-recovery), phase 25 : ces deux routes sont bloquées si
// gameState.combat.active, donc un scénario qui ne déclenche jamais de combat
// est nécessaire (contrairement à campaigns/test-combat-*.js). Pas une vraie
// campagne jouable : à ne pas afficher comme choix "sérieux" côté admin une
// fois les tests terminés.
//
// `class` référence un id de systems/dnd5e/data/classes.json. Voir
// campaigns/_exemple.js pour le schéma complet.

module.exports = {
  id: "test-hors-combat-conversions",
  title: "[TEST] Hors combat — Ensorceleur/Magicien",
  system: "dnd5e",
  synopsis:
    "Scénario de test technique, sans combat, pour vérifier la conversion de ressources hors combat (Flexible Casting, Récupération arcanique).",
  intro: `Une auberge tranquille en fin de soirée, aucun danger en vue. Pas de politesse, pas de mise en contexte : c'est un test technique.`,
  objective: "Aucun objectif de jeu — scénario technique.",
  gmPrompt: `CECI EST UN SCÉNARIO DE TEST TECHNIQUE, PAS UNE VRAIE HISTOIRE.
Ne déclenche JAMAIS de combat, quoi que les joueurs disent ou fassent — aucune balise [COMBAT DEBUT:...] ne doit jamais apparaître dans tes réponses. Réponds en 1-2 phrases neutres à chaque action, sans enjeu narratif, sans PNJ hostile, sans rebondissement. L'objectif est uniquement de laisser les joueurs manipuler leurs ressources hors combat.`,
  victoryMessage: "🏆 Test terminé.",

  pregens: [],

  namedNpcs: [],
};
