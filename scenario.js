// Scénario fixe : "La Crypte du Comte Rigobert"
// Isolé pour faciliter le remplacement futur par d'autres aventures.

const SCENARIO = {
  title: "La Crypte du Comte Rigobert",
  objective:
    "Pénétrez dans la crypte, récupérez la Cloche Dorée, rentrez vivants. Neutraliser Rigobert est optionnel mais apprécié.",
  intro: `Le village de Patelin-sur-Boue est en crise. Le Comte Rigobert — nécromancien raté, dramaturge du dimanche et collectionneur de capes noires — a volé la Cloche Dorée du beffroi. Sans elle, les vaches ne donnent plus de lait, les poulaillers sont silencieux et le boulanger ne sait plus quand se lever.

Vous êtes les héros que le village méritait probablement pas, mais qu'il a eus quand même.`,
};

// Personnages prédéfinis — utilisés par game-state.js pour initialiser/reset l'état.
const CHARACTERS = {
  simil: {
    name: "Simil",
    character: "Barbare",
    emoji: "⚔️",
    hp: 30,
    maxHp: 30,
    stats: {
      force: 18,
      dexterite: 10,
      constitution: 16,
      intelligence: 6,
      sagesse: 8,
      charisme: 9,
    },
    alive: true,
  },
  nathan: {
    name: "Nathan",
    character: "Mage",
    emoji: "🧙",
    hp: 16,
    maxHp: 16,
    stats: {
      force: 6,
      dexterite: 14,
      constitution: 10,
      intelligence: 18,
      sagesse: 14,
      charisme: 12,
    },
    alive: true,
  },
};

module.exports = { SCENARIO, CHARACTERS };
