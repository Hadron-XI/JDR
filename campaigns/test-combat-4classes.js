// Campagne de TEST — combat contre des gobelins/un chef gobelin, pour vérifier
// les mécaniques de classe Paladin/Clerc/Occultiste/Voleur (sorts, emplacements,
// attaque sournoise, etc.) en conditions réelles de combat dnd5e. Pas une vraie
// campagne jouable : à ne pas afficher comme choix "sérieux" côté admin une
// fois les tests terminés. Sur le même principe que
// campaigns/test-combat-gobelins.js (qui teste Guerrier/Voleur/Clerc sans sorts).
//
// Les 3 pregens lanceurs de sorts (Paladin/Clerc/Occultiste) utilisent le
// champ optionnel `spellsKnown` (voir docs/adr/.../02-phase-2-personnages.md)
// pour démarrer directement avec des sorts connus/préparés au lieu de devoir
// les choisir en jeu via une montée de niveau. Le Voleur n'en a pas : aucun
// sort compatible avec cette classe dans le dataset (voir
// audit-sorts-capacites-talents.md §1).
//
// Des fichiers d'import JSON équivalents existent aussi à côté de ce fichier
// (campaigns/paladin-test-import.json, cleric-test-import.json,
// warlock-test-import.json) — même personnages, format "import de
// personnage" de la page admin plutôt que pregen de campagne. Les deux
// chemins donnent aujourd'hui le même résultat en jeu ; conservés pour tester
// aussi le flux d'import indépendamment des pregens.
//
// `class` référence un id de systems/dnd5e/data/classes.json, `itemId` un id
// de systems/dnd5e/data/equipment.json ou systems/dnd5e/data/magic-items.json,
// `spellsKnown` des ids de systems/dnd5e/data/spells.json (ids vérifiés à la
// création de ce fichier). Voir campaigns/_exemple.js pour le schéma complet.

module.exports = {
  id: "test-combat-4classes",
  title: "[TEST] Combat — Paladin/Clerc/Occultiste/Voleur",
  system: "dnd5e",
  synopsis:
    "Scénario de test technique : une bande de gobelins menée par un hobgoblin bloque un pont, sans enjeu narratif, pour vérifier sorts, emplacements et capacités de classe (Paladin, Clerc, Occultiste, Voleur) en combat dnd5e de bout en bout.",
  intro: `Un pont de pierre en ruine, trois gobelins et un hobgoblin qui en a manifestement marre d'attendre. Pas de politesse, pas de mise en contexte : c'est un test de combat.`,
  objective: "Survivre au combat contre les 3 gobelins et le hobgoblin (ou les mettre en fuite).",
  gmPrompt: `CECI EST UN SCÉNARIO DE TEST TECHNIQUE, PAS UNE VRAIE HISTOIRE.
Dès le premier message (narration d'ouverture ou premier tour joueur), déclenche immédiatement un combat avec la balise [COMBAT DEBUT:goblin:3,hobgoblin:1] — une phrase ou deux de mise en scène suffisent (embuscade sur un pont), pas de développement narratif, pas de social/exploration avant le combat.
Ne raccourcis ni ne retarde le combat : laisse la machine à états (initiative, tours) se dérouler normalement jusqu'à la victoire, la fuite ou la mort des adversaires, puis termine par [COMBAT FIN].
Encourage activement chaque joueur à utiliser les capacités propres à sa classe (sorts pour Paladin/Clerc/Occultiste, attaque sournoise pour le Voleur) plutôt que de systématiquement suggérer l'attaque à l'arme de base.
Pas de rebondissement, pas de PNJ additionnel, pas de deuxième vague — l'objectif est uniquement de vérifier que les mécaniques de classe fonctionnent.`,
  victoryMessage: "🏆 Combat de test terminé — gobelins et hobgoblin sont vaincus (ou en fuite).",

  pregens: [
    {
      id: "paladin-test",
      name: "Ser Aldric",
      class: "paladin",
      level: 4,
      abilityScores: { str: 16, dex: 10, con: 14, int: 8, wis: 10, cha: 14 },
      equipment: [
        { itemId: "longsword", quantity: 1, equipped: true },
        { itemId: "shield", quantity: 1, equipped: true },
        { itemId: "chain-mail", quantity: 1, equipped: true },
        { itemId: "javelin", quantity: 5, equipped: false },
        { itemId: "amulet", quantity: 1, equipped: false },
        { itemId: "priests-pack", quantity: 1, equipped: false },
        { itemId: "potion-of-healing", quantity: 2, equipped: false },
      ],
      spellsKnown: ["cure-wounds", "bless", "shield-of-faith", "command", "divine-favor"],
      personalQuest: null,
    },
    {
      id: "cleric-test",
      class: "cleric",
      name: "Osric",
      level: 4,
      abilityScores: { str: 13, dex: 10, con: 14, int: 8, wis: 16, cha: 12 },
      equipment: [
        { itemId: "mace", quantity: 1, equipped: true },
        { itemId: "scale-mail", quantity: 1, equipped: true },
        { itemId: "shield", quantity: 1, equipped: true },
        { itemId: "amulet", quantity: 1, equipped: false },
        { itemId: "priests-pack", quantity: 1, equipped: false },
        { itemId: "potion-of-healing", quantity: 2, equipped: false },
      ],
      spellsKnown: [
        "sacred-flame",
        "guidance",
        "spare-the-dying",
        "thaumaturgy",
        "cure-wounds",
        "guiding-bolt",
        "bless",
        "shield-of-faith",
        "command",
        "spiritual-weapon",
        "lesser-restoration",
        "aid",
      ],
      personalQuest: null,
    },
    {
      id: "warlock-test",
      class: "warlock",
      name: "Mirelle",
      level: 4,
      abilityScores: { str: 8, dex: 14, con: 14, int: 10, wis: 10, cha: 16 },
      equipment: [
        { itemId: "dagger", quantity: 1, equipped: true },
        { itemId: "crossbow-light", quantity: 1, equipped: false },
        { itemId: "crossbow-bolt", quantity: 20, equipped: false },
        { itemId: "leather-armor", quantity: 1, equipped: true },
        { itemId: "rod", quantity: 1, equipped: false },
        { itemId: "scholars-pack", quantity: 1, equipped: false },
        { itemId: "potion-of-healing", quantity: 2, equipped: false },
      ],
      spellsKnown: [
        "eldritch-blast",
        "chill-touch",
        "minor-illusion",
        "hellish-rebuke",
        "charm-person",
        "invisibility",
        "mirror-image",
        "hold-person",
      ],
      personalQuest: null,
    },
    {
      id: "rogue-test",
      class: "rogue",
      name: "Fifi Lestrapes",
      level: 4,
      abilityScores: { str: 10, dex: 16, con: 13, int: 12, wis: 10, cha: 14 },
      equipment: [
        { itemId: "rapier", quantity: 1, equipped: true },
        { itemId: "shortbow", quantity: 1, equipped: false },
        { itemId: "arrow", quantity: 20, equipped: false },
        { itemId: "leather-armor", quantity: 1, equipped: true },
        { itemId: "thieves-tools", quantity: 1, equipped: false },
        { itemId: "dagger", quantity: 2, equipped: false },
        { itemId: "burglars-pack", quantity: 1, equipped: false },
        { itemId: "potion-of-healing", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
  ],

  namedNpcs: [],
};
