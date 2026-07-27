// Système léger — règles maison inspirées de D&D (d20 flat, pas de niveaux,
// pas d'emplacements de sorts). Résolution 100% déléguée au MJ IA : ce module
// n'a aucune logique de résolution en code, contrairement à systems/dnd5e/.
//
// CLASSES et ITEMS sont repris tels quels de l'ancien scenario.js (déplacés,
// pas réécrits) — aucun changement de comportement observable en jeu.

// --- Classes jouables -------------------------------------------------------

const CLASSES = {
  barbare: {
    name: "Barbare",
    emoji: "⚔️",
    hp: 30,
    flaw: "croit tout résoudre en cassant",
    stats: { force: 18, dexterite: 10, constitution: 16, intelligence: 6, sagesse: 8, charisme: 9 },
    startingKit: [
      { itemId: "hache-guerre", quantity: 1 },
      { itemId: "cuirasse-cuir", quantity: 1 },
      { itemId: "quartier-viande", quantity: 1 },
    ],
  },
  mage: {
    name: "Mage",
    emoji: "🧙",
    hp: 16,
    flaw: "cite des références obscures",
    stats: { force: 6, dexterite: 14, constitution: 10, intelligence: 18, sagesse: 14, charisme: 12 },
    startingKit: [
      { itemId: "baton-apprenti", quantity: 1 },
      { itemId: "robe-mage", quantity: 1 },
      { itemId: "parchemin-lumiere", quantity: 1 },
    ],
  },
  rodeur: {
    name: "Rôdeur",
    emoji: "🏹",
    hp: 22,
    flaw: "parle aux animaux plutôt qu'aux humains",
    stats: { force: 12, dexterite: 16, constitution: 14, intelligence: 10, sagesse: 14, charisme: 8 },
    startingKit: [
      { itemId: "arc-court", quantity: 1 },
      { itemId: "cuirasse-cuir", quantity: 1 },
      { itemId: "pomme", quantity: 2 },
    ],
  },
  paladin: {
    name: "Paladin",
    emoji: "🛡️",
    hp: 26,
    flaw: "fait des serments impossibles à tenir",
    stats: { force: 16, dexterite: 8, constitution: 14, intelligence: 10, sagesse: 12, charisme: 16 },
    startingKit: [
      { itemId: "epee-courte", quantity: 1 },
      { itemId: "cotte-mailles", quantity: 1 },
      { itemId: "potion-soin", quantity: 1 },
    ],
  },
  voleur: {
    name: "Voleur",
    emoji: "🗡️",
    hp: 18,
    flaw: "vole même ses alliés par réflexe",
    stats: { force: 10, dexterite: 18, constitution: 12, intelligence: 12, sagesse: 10, charisme: 14 },
    startingKit: [
      { itemId: "dague-crantee", quantity: 1 },
      { itemId: "anneau-protection", quantity: 1 },
      { itemId: "pain", quantity: 1 },
    ],
  },
};

// --- Catalogue des objets ---------------------------------------------------
// Chaque objet a un id stable (clé de cet objet), une catégorie, et des champs
// propres à sa catégorie. `price` est purement informatif (pas d'économie).
// `stackable` distingue les objets empilables (quantité) des objets uniques
// avec état (équipé ou non).

const ITEMS = {
  // --- Armes ---
  "epee-courte": {
    id: "epee-courte", category: "arme", name: "Épée courte", emoji: "🗡️",
    stackable: false, price: 15,
    description: "Une lame simple mais fiable, entretenue avec un soin presque suspect par son ancien propriétaire.",
    damageAmount: "1d6", damageType: "tranchant",
    statRequirement: { stat: "force", min: 10 },
  },
  "hache-guerre": {
    id: "hache-guerre", category: "arme", name: "Hache de guerre", emoji: "🪓",
    stackable: false, price: 25,
    description: "Une hache à deux mains taillée pour fendre le bois, les boucliers, et occasionnellement les portes récalcitrantes.",
    damageAmount: "1d8", damageType: "tranchant",
    statRequirement: { stat: "force", min: 14 },
  },
  "baton-apprenti": {
    id: "baton-apprenti", category: "arme", name: "Bâton d'apprenti", emoji: "🪄",
    stackable: false, price: 20,
    description: "Un bâton en bois noueux qui canalise (vaguement) l'énergie magique. Sert aussi de canne en cas d'urgence.",
    damageAmount: "1d6", damageType: "magique",
    statRequirement: { stat: "intelligence", min: 12 },
  },
  "arc-court": {
    id: "arc-court", category: "arme", name: "Arc court", emoji: "🏹",
    stackable: false, price: 20,
    description: "Un arc léger et maniable, idéal pour décocher une flèche avant que l'ennemi ne réalise qu'il est visé.",
    damageAmount: "1d6", damageType: "perforant",
    statRequirement: { stat: "dexterite", min: 12 },
  },
  "dague-crantee": {
    id: "dague-crantee", category: "arme", name: "Dague crantée", emoji: "🔪",
    stackable: false, price: 10,
    description: "Une lame courte au tranchant irrégulier, plus douloureuse à retirer qu'à planter.",
    damageAmount: "1d4", damageType: "tranchant",
    statRequirement: { stat: "dexterite", min: 10 },
  },

  // --- Armures ---
  "cuirasse-cuir": {
    id: "cuirasse-cuir", category: "armure", name: "Cuirasse de cuir", emoji: "🧥",
    stackable: false, price: 12,
    description: "Une armure de cuir bouilli, souple et silencieuse — parfaite pour ceux qui préfèrent ne pas se faire remarquer.",
    damageReduction: 1,
    statRequirement: { stat: "constitution", min: 8 },
  },
  "cotte-mailles": {
    id: "cotte-mailles", category: "armure", name: "Cotte de mailles", emoji: "🛡️",
    stackable: false, price: 30,
    description: "Un enchevêtrement d'anneaux de métal qui encaisse bien les coups, mais fait un boucan infernal en marchant.",
    damageReduction: 2,
    statRequirement: { stat: "constitution", min: 12 },
  },
  "robe-mage": {
    id: "robe-mage", category: "armure", name: "Robe d'apprenti", emoji: "🥋",
    stackable: false, price: 8,
    description: "Une robe brodée de symboles arcaniques dont la moitié ne veulent probablement rien dire. Protège surtout du froid.",
    damageReduction: 0,
    statRequirement: { stat: "intelligence", min: 8 },
  },

  // --- Anneaux et amulettes ---
  "anneau-protection": {
    id: "anneau-protection", category: "anneau", name: "Anneau de protection", emoji: "💍",
    stackable: false, price: 40,
    description: "Un anneau terni gravé de runes protectrices. Diffuse une aura ténue qui repousse les petits maléfices, en permanence.",
    effect: "Une aura ténue repousse les petits maléfices.",
    activation: "permanent",
  },
  "amulette-chance": {
    id: "amulette-chance", category: "anneau", name: "Amulette du hasard heureux", emoji: "🧿",
    stackable: false, price: 35,
    description: "Un pendentif en verre coloré censé attirer la chance. Ne fonctionne, semble-t-il, qu'au moment le plus critique.",
    effect: "Porte chance au porteur au moment critique.",
    activation: "sur action",
  },

  // --- Potions ---
  "potion-soin": {
    id: "potion-soin", category: "potion", name: "Potion de soin", emoji: "🧪",
    stackable: true, price: 10,
    description: "Une fiole d'un liquide rougeâtre au goût de framboise âcre. Referme les plaies presque instantanément.",
    effect: "Restaure des points de vie.", duration: "immédiat",
  },
  "potion-force": {
    id: "potion-force", category: "potion", name: "Philtre de force", emoji: "💪",
    stackable: true, price: 15,
    description: "Une potion épaisse et musclée qui donne temporairement l'impression de pouvoir soulever une charrette.",
    effect: "Augmente temporairement la force.", duration: "quelques minutes",
  },

  // --- Nourriture ---
  "pomme": {
    id: "pomme", category: "nourriture", name: "Pomme", emoji: "🍎",
    stackable: true, price: 1,
    description: "Une pomme bien croquante, un peu meurtrie sur un côté à force de rebondir dans le paquetage.",
    foodPoints: 2, shelfLifeDays: 7,
  },
  "quartier-viande": {
    id: "quartier-viande", category: "nourriture", name: "Quartier de viande cru", emoji: "🥩",
    stackable: true, price: 4,
    description: "Un morceau de viande crue d'origine incertaine. Nourrissant, mais fortement recommandé de le cuisiner avant de le manger.",
    foodPoints: 6, shelfLifeDays: 3,
  },
  "pain": {
    id: "pain", category: "nourriture", name: "Miche de pain", emoji: "🍞",
    stackable: true, price: 2,
    description: "Une miche de pain à la croûte robuste — presque autant utile comme arme contondante que comme repas.",
    foodPoints: 3, shelfLifeDays: 5,
  },

  // --- Parchemins ---
  "parchemin-lumiere": {
    id: "parchemin-lumiere", category: "parchemin", name: "Parchemin de lumière", emoji: "📜",
    stackable: true, price: 12,
    description: "Un parchemin couvert d'une formule scintillante qui illumine une zone sombre le temps de sa lecture.",
    effect: "Illumine une zone sombre.", learnable: true,
  },
  "parchemin-teleportation": {
    id: "parchemin-teleportation", category: "parchemin", name: "Parchemin de téléportation mineure", emoji: "📜",
    stackable: true, price: 40,
    description: "Un parchemin instable qui déplace son lecteur de quelques mètres — dans une direction pas toujours prévisible.",
    effect: "Déplace le lecteur de quelques mètres.", learnable: false,
  },
};

// --- Fragment de prompt : règles de résolution -----------------------------
// Extrait à l'identique du bloc "RÈGLES D&D SIMPLIFIÉES" / "DÉGÂTS" / "OBJETS"
// qui était en dur dans gm.js#buildSystemPrompt(). Aucune balise, aucun texte
// n'a changé — seul l'endroit où ce texte est assemblé a bougé.
function buildRulesPromptFragment(_gameState) {
  const itemCatalogDesc = Object.values(ITEMS)
    .map((it) => `${it.id} (${it.name})`)
    .join(", ");

  return `RÈGLES D&D SIMPLIFIÉES :
- Quand une action nécessite un jet, indique-le clairement : [JET D20 REQUIS]
- Interprète les résultats de dés fournis par les joueurs selon le contexte
- 1-5 : échec catastrophique + humiliation
- 6-10 : échec simple
- 11-15 : succès partiel
- 16-19 : succès
- 20 : succès critique spectaculaire

DÉGÂTS : utilise les dés appropriés (d6 pour attaques basiques, d8 pour la hache, d6 pour sorts)
Mets à jour les PV dans ta réponse avec la balise : [PV:id_joueur:X] où id_joueur est l'identifiant du joueur (par exemple [PV:simil:25]).

OBJETS :
Catalogue des objets disponibles (id → nom) : ${itemCatalogDesc}
Pour donner un objet à un joueur en récompense d'une action ou d'une découverte, utilise la balise :
[OBJET:id_joueur:id_objet:quantite]
où id_joueur est l'identifiant du joueur (ex: simil) et id_objet un identifiant EXACT du catalogue ci-dessus (ex: potion-soin). N'invente jamais d'id_objet hors catalogue.`;
}

module.exports = {
  id: "leger",
  label: "Système léger",
  characteristics: ["force", "dexterite", "constitution", "intelligence", "sagesse", "charisme"],
  getClasses() {
    return CLASSES;
  },
  getItems() {
    return ITEMS;
  },
  buildRulesPromptFragment,
  // Pas de getSpells/getMonsters/resolveRoll : la résolution reste 100%
  // déléguée au MJ IA, comme aujourd'hui.
};
