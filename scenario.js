// Scénario et classes de personnages.
// Isolé pour faciliter le remplacement futur par d'autres aventures.

const SCENARIO = {
  title: "La Crypte du Comte Rigobert",
  objective:
    "Pénétrez dans la crypte, récupérez la Cloche Dorée, rentrez vivants. Neutraliser Rigobert est optionnel mais apprécié.",
  intro: `Le village de Patelin-sur-Boue est en crise. Le Comte Rigobert — nécromancien raté, dramaturge du dimanche et collectionneur de capes noires — a volé la Cloche Dorée du beffroi. Sans elle, les vaches ne donnent plus de lait, les poulaillers sont silencieux et le boulanger ne sait plus quand se lever.

Vous êtes les héros que le village méritait probablement pas, mais qu'il a eus quand même.`,
};

// Classes jouables avec leurs statistiques de base.
const CLASSES = {
  barbare: {
    name: "Barbare",
    emoji: "⚔️",
    hp: 30,
    flaw: "croit tout résoudre en cassant",
    stats: { force: 18, dexterite: 10, constitution: 16, intelligence: 6, sagesse: 8, charisme: 9 },
  },
  mage: {
    name: "Mage",
    emoji: "🧙",
    hp: 16,
    flaw: "cite des références obscures",
    stats: { force: 6, dexterite: 14, constitution: 10, intelligence: 18, sagesse: 14, charisme: 12 },
  },
  rodeur: {
    name: "Rôdeur",
    emoji: "🏹",
    hp: 22,
    flaw: "parle aux animaux plutôt qu'aux humains",
    stats: { force: 12, dexterite: 16, constitution: 14, intelligence: 10, sagesse: 14, charisme: 8 },
  },
  paladin: {
    name: "Paladin",
    emoji: "🛡️",
    hp: 26,
    flaw: "fait des serments impossibles à tenir",
    stats: { force: 16, dexterite: 8, constitution: 14, intelligence: 10, sagesse: 12, charisme: 16 },
  },
  voleur: {
    name: "Voleur",
    emoji: "🗡️",
    hp: 18,
    flaw: "vole même ses alliés par réflexe",
    stats: { force: 10, dexterite: 18, constitution: 12, intelligence: 12, sagesse: 10, charisme: 14 },
  },
};

module.exports = { SCENARIO, CLASSES };
