// Scénarios de jeu (système léger).
// Ajouter un scénario : créer une nouvelle entrée dans SCENARIOS avec les champs requis.
// Les classes jouables et le catalogue d'objets vivent désormais dans
// systems/leger/ (voir docs/adr/systemes_jeu_multiples/01-phase-1-fondation-donnees-regles.md).

// --- Scénarios -------------------------------------------------------------

const SCENARIOS = {
  "crypte-rigobert": {
    id: "crypte-rigobert",
    title: "La Crypte du Comte Rigobert",
    duration: "20 min",
    synopsis:
      "Le Comte Rigobert — nécromancien raté, dramaturge du dimanche et collectionneur de capes noires — a volé la Cloche Dorée du beffroi de Patelin-sur-Boue. Sans elle, les vaches ne donnent plus de lait, les poulaillers sont silencieux et le boulanger ne sait plus quand se lever. Les aventuriers doivent pénétrer dans sa crypte, récupérer la cloche et neutraliser (si possible) cet inquiétant incompétent.",
    objective:
      "Pénétrez dans la crypte, récupérez la Cloche Dorée, rentrez vivants. Neutraliser Rigobert est optionnel mais apprécié.",
    intro: `Le village de Patelin-sur-Boue est en crise. Le Comte Rigobert — nécromancien raté, dramaturge du dimanche et collectionneur de capes noires — a volé la Cloche Dorée du beffroi. Sans elle, les vaches ne donnent plus de lait, les poulaillers sont silencieux et le boulanger ne sait plus quand se lever.

Vous êtes les héros que le village méritait probablement pas, mais qu'il a eus quand même.`,
    gmPrompt: `Le Comte Rigobert, nécromancien incompétent et théâtral, a volé la Cloche Dorée du village de Patelin-sur-Boue.
Les héros doivent pénétrer dans sa crypte et récupérer la cloche.
Durée cible : 20 minutes. 3 actes : couloirs/sbires → salle du trésor → confrontation Rigobert.
Rigobert est dramatique, incompétent et susceptible. Ses sbires sont pathétiques mais vaguement dangereux.`,
    victoryMessage:
      "🏆 La Cloche Dorée est récupérée. Patelin-sur-Boue est sauvé !",
  },

  "mines-gromboblik": {
    id: "mines-gromboblik",
    title: "Les Mines de Gromboblik",
    duration: "25 min",
    synopsis:
      "Gromboblik 1er, roi gobelin autoproclamé (couronné d'un diadème en papier aluminium), a envahi les mines abandonnées de la région avec une troupe de douze gobelins incompétents. Il y retient prisonnier Marius le forgeron, venu chercher du minerai. Sans lui, les fers à cheval s'effritent, les outils rouillent, et surtout — les fûts de bière ne peuvent plus être refermés correctement. La catastrophe.",
    objective:
      "Descendez dans les mines, libérez Marius le forgeron et récupérez son Enclume Enchantée. Gromboblik mérite une bonne leçon.",
    intro: `Les habitants de Patelin-sur-Boue ont un nouveau problème. Marius le forgeron n'est pas rentré des mines — et sans lui, les fers à cheval s'effritent, les outils rouillent et surtout, les fûts de bière ne peuvent plus être refermés correctement.

Des bruits de tambourins et de chants gutturaux s'échappent des entrailles de la colline. Les gobelins ont emménagé.

Vous êtes les héros que Patelin-sur-Boue méritait probablement pas, mais qu'il a eus quand même. Encore.`,
    gmPrompt: `Gromboblik 1er, roi gobelin autoproclamé (couronné d'un diadème en papier aluminium), a envahi les mines abandonnées avec une troupe de douze gobelins incompétents. Il retient prisonnier Marius le forgeron et son Enclume Enchantée (qui frappe les clous toute seule).
Les héros doivent descendre dans les mines, libérer Marius et récupérer l'enclume.
Durée cible : 25 minutes. 3 actes : entrée/tunnels → salle du trône de fortune → confrontation Gromboblik.
Gromboblik est couard, pompeux et négocie en permanence malgré lui. Il pleure facilement.`,
    victoryMessage:
      "🏆 Marius est libéré et l'Enclume Enchantée récupérée. Les fûts de bière sont sauvés !",
  },
};

module.exports = { SCENARIOS };
