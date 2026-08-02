// Campagne de TEST — pas une vraie campagne jouable, ne pas proposer comme
// choix "sérieux" côté admin. Créée pour rejouer en conditions réelles les
// cas documentés comme "non couverts" dans docs/adr/UI/01-, 02- et
// 03-*.md (barre d'action façon BG3) : capacités jouables au clic direct
// (Second Souffle, Action Surge, Attaque téméraire, Se cacher, Défense
// patiente, Pas du vent) et menus de ciblage (Inspiration bardique, Rafale
// de coups, Frappe à mains nues, Forme sauvage, Créer/Convertir un
// emplacement) pour des classes absentes de test-combat-4classes.js
// (Paladin/Clerc/Occultiste/Voleur) et test-combat-barbare-barde.js.
//
// Aucun pregen ici : les personnages sont importés un par un depuis les
// fichiers campaigns/<classe>-test-import.json existants (POST
// /admin/campaigns/test-phase-verification/characters/import), qui couvrent
// déjà Guerrier/Barbare/Moine/Barde/Voleur/Ensorceleur/Druide niveau 4.
module.exports = {
  id: "test-phase-verification",
  title: "[TEST] Vérification barre d'action — classes hors test-combat-4classes",
  system: "dnd5e",
  synopsis:
    "Scénario de test technique : déclenche un combat immédiat pour vérifier en conditions réelles les capacités jouables au clic et les menus de ciblage de la barre d'action (docs/adr/UI/) pour les classes absentes des autres campagnes de test.",
  intro: `Une clairière, des gobelins hostiles. Pas de mise en scène : c'est un test technique.`,
  objective: "Survivre au combat contre les gobelins (ou les mettre en fuite).",
  gmPrompt: `CECI EST UN SCÉNARIO DE TEST TECHNIQUE, PAS UNE VRAIE HISTOIRE.
Dès le premier message, déclenche immédiatement un combat avec la balise [COMBAT DEBUT:goblin:4] — une phrase suffit, pas de développement narratif.
Ne raccourcis ni ne retarde le combat : laisse la machine à états se dérouler normalement jusqu'à la victoire, la fuite ou la mort des adversaires, puis termine par [COMBAT FIN].
Encourage activement chaque joueur à utiliser les capacités propres à sa classe plutôt que l'attaque de base.
Pas de rebondissement, pas de PNJ additionnel — l'objectif est uniquement de vérifier que ces mécaniques fonctionnent.`,
  victoryMessage: "🏆 Combat de test terminé.",

  pregens: [],

  namedNpcs: [],
};
