// Modèle de fichier de campagne D&D 5E — un fichier par campagne, écrit à la
// main (voir README.md, rubrique "Outils d'auteur"), sur le même principe que
// scenario.js pour le système léger. Ce fichier n'est PAS une vraie campagne
// jouable : il illustre le schéma décrit dans
// docs/adr/systemes_jeu_multiples/02-phase-2-personnages.md et fournit le
// noyau de classes préconstruites de départ, en attendant qu'une vraie
// campagne (avec sa propre intrigue) soit écrite par Nathan sur ce modèle.
//
// `class` référence un id de systems/dnd5e/data/classes.json.
// `personalQuest` est laissé vide ici : la quête personnelle d'un pregen est
// propre à l'intrigue de la campagne qui l'utilise, elle n'a donc de sens
// que dans un vrai fichier de campagne, pas dans ce modèle générique.

module.exports = {
  id: "exemple",
  title: "Campagne d'exemple (non jouable)",
  system: "dnd5e",
  synopsis: "",
  intro: "",
  objective: "",
  gmPrompt: "",

  pregens: [
    {
      id: "barbare-type",
      class: "barbarian",
      name: "Grondin",
      level: 1,
      abilityScores: { str: 15, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
      equipment: [
        { itemId: "greataxe", quantity: 1, equipped: true },
        { itemId: "handaxe", quantity: 2, equipped: false },
        { itemId: "explorers-pack", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
    {
      id: "mage-type",
      class: "wizard",
      name: "Elowen",
      level: 1,
      abilityScores: { str: 8, dex: 13, con: 14, int: 15, wis: 12, cha: 10 },
      equipment: [
        { itemId: "quarterstaff", quantity: 1, equipped: true },
        { itemId: "dagger", quantity: 1, equipped: false },
        { itemId: "scholars-pack", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
    {
      id: "rodeur-type",
      class: "ranger",
      name: "Faelan",
      level: 1,
      abilityScores: { str: 12, dex: 15, con: 13, int: 8, wis: 14, cha: 10 },
      equipment: [
        { itemId: "longbow", quantity: 1, equipped: true },
        { itemId: "shortsword", quantity: 2, equipped: false },
        { itemId: "leather-armor", quantity: 1, equipped: true },
        { itemId: "explorers-pack", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
    {
      id: "paladin-type",
      class: "paladin",
      name: "Osric",
      level: 1,
      abilityScores: { str: 15, dex: 10, con: 13, int: 8, wis: 12, cha: 14 },
      equipment: [
        { itemId: "longsword", quantity: 1, equipped: true },
        { itemId: "shield", quantity: 1, equipped: true },
        { itemId: "chain-mail", quantity: 1, equipped: true },
        { itemId: "priests-pack", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
    {
      id: "voleur-type",
      class: "rogue",
      name: "Sable",
      level: 1,
      abilityScores: { str: 8, dex: 15, con: 13, int: 10, wis: 12, cha: 14 },
      equipment: [
        { itemId: "rapier", quantity: 1, equipped: true },
        { itemId: "shortbow", quantity: 1, equipped: false },
        { itemId: "leather-armor", quantity: 1, equipped: true },
        { itemId: "burglars-pack", quantity: 1, equipped: false },
        { itemId: "potion-of-healing", quantity: 1, equipped: false },
      ],
      personalQuest: null,
    },
  ],

  // PNJ riches (scénarios enrichis, voir docs/plans/scenarios-enrichis-scenes-pnj.md)
  // — fiches keyed par id, injectées en détail uniquement quand le PNJ est
  // présent dans la scène courante (voir `scenes` plus bas), sinon réduites à
  // un index one-liner (nom + rôle) pour ne pas faire exploser le prompt.
  // `role` reste une chaîne libre non câblée dans le code (ex. "protagoniste"/
  // "antagoniste"/"neutre"/"marchand" — ce dernier peut être référencé par un
  // `merchants[i].pnjId` ci-dessous).
  pnj: {
    // "borgo": {
    //   name: "Borgo le Forgeron",
    //   role: "marchand",
    //   description: "...",
    //   motivation: "...",
    //   voice: "...",
    //   relationships: "...",
    //   etatInitial: "...",
    //   secret: undefined, // optionnel — jamais injecté avant sa scène de révélation
    // },
  },

  // Réseau de scènes (scénarios enrichis) — `requires` calcule l'accessibilité
  // à la volée à partir des scènes déjà résolues ([SCÈNE RÉSOLUE:id]), vide/
  // absent = toujours accessible (lieu-hub). [SCÈNE:id] navigue librement
  // vers n'importe quel id, jamais une position dans ce tableau.
  scenes: [
    // {
    //   id: "entree",
    //   title: "...",
    //   briefing: "...",
    //   location: "...",
    //   localObjective: "...",
    //   pnjPresent: ["borgo"],
    //   requires: [],
    //   transitionHint: "...",
    // },
  ],

  // Fins multiples (réussite/échec), voir balise [FIN:id_fin] — [FIN] seul
  // reste rétrocompatible (repli sur victoryMessage).
  endings: [
    // { id: "victoire-...", type: "victoire", message: "🏆 ..." },
    // { id: "echec-...", type: "echec", message: "💀 ..." },
  ],

  // Marchands PNJ (chantier marchand, voir docs/adr/systemes_jeu_multiples/
  // 28-phase-28-marchand.md) — stock fixe déclaré ici, prix au format SRD
  // {quantity, unit} (comme equipment.json#cost). `pnjId` référence un id de
  // `pnj` ci-dessus (le nom affiché vient de pnj[pnjId].name, ce marchand n'a
  // plus son propre champ `name`) — un pnjId inconnu exclut le marchand
  // entier au chargement de la campagne (voir game-state.js#validMerchantEntries).
  // Le MJ déclenche l'ouverture de l'étal en jeu via la balise
  // [BOUTIQUE:id_marchand] ; le serveur gère seul prix/stock/monnaie ensuite.
  // quantity: null = stock illimité.
  merchants: [
    // {
    //   id: "echoppe-borgo",
    //   pnjId: "borgo",
    //   stock: [
    //     { itemId: "longsword", price: { quantity: 15, unit: "gp" }, quantity: 3 },
    //     { itemId: "torch", price: { quantity: 1, unit: "cp" }, quantity: null },
    //   ],
    // },
  ],
};
