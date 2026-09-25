// Premier "vrai" scénario écrit sur le format enrichi (voir
// docs/plans/scenarios-enrichis-scenes-pnj.md) — sert de test avec le groupe
// d'amis de Nathan. Ton fantaisie sérieuse (pas de comique/parodie, contraste
// avec crypte-rigobert/mines-gromboblik), durée cible ~2h, pensé pour laisser
// les joueurs mener l'enquête dans l'ordre de leur choix (deux pistes
// indépendantes avant l'accès aux galeries), avec des combats simples
// (garde des galeries) et un combat final plus tactique (captifs enchaînés
// à gérer en plus des ennemis).
//
// `class` référence un id de systems/dnd5e/data/classes.json.
// Sorts non pré-remplis pour Sœur Mira/Bram (Clerc/Magicien) : à préparer en
// jeu via POST /prepare-spells plutôt que fabriqués ici sans vérification du
// catalogue de sorts.

module.exports = {
  id: "ombre-sous-val-corbin",
  title: "L'Ombre sous Val-Corbin",
  system: "dnd5e",
  duration: "2h", // informationnel — affiché en admin, non consommé par le moteur

  tone:
    "Fantaisie sérieuse. Pas d'humour ni de parodie : la tension monte avec les indices, l'inquiétude est réelle, et les PNJ ont des motivations cohérentes plutôt que des tics comiques.",
  context: {
    world: "Médiéval-fantastique classique, sans magie extravagante — les habitants ordinaires ne côtoient le surnaturel qu'à travers des légendes locales, jusqu'à cette histoire.",
    place: "Val-Corbin, bourg minier isolé au pied d'une chaîne montagneuse, dernier avant-poste avant plusieurs jours de route vers la capitale la plus proche.",
  },
  synopsis:
    "Depuis six semaines, un habitant de Val-Corbin disparaît à chaque nuit sans lune. La garde locale, débordée, penche pour des loups ou des bandits de montagne. La vérité est plus ancienne et plus proche : Frère Aldric, le prêtre respecté de la chapelle du bourg, nourrit en secret une entité scellée sous l'édifice — l'Œil Tari — convaincu que chaque victime le rapproche d'une vérité divine. Les PJ arrivent à Val-Corbin alors que la prochaine nuit sans lune approche.",
  intro:
    "La route qui descend vers Val-Corbin serpente entre des pins noirs et des affleurements de schiste. Le bourg est plus silencieux qu'il ne devrait l'être pour l'heure — portes closes, quelques regards inquiets aux fenêtres. À l'auberge de la Dernière Chandelle, la Capitaine Elsa Rochenoire tente de rassurer une poignée d'habitants sur le prochain tour de garde. Une nuit sans lune approche, et Val-Corbin a déjà perdu six des siens.",
  objective:
    "Découvrir ce qui se cache derrière les disparitions de Val-Corbin et mettre fin à la menace avant la prochaine nuit sans lune.",
  limits: [
    "Frère Aldric ne doit jamais être démasqué comme coupable avant que les PJ n'aient rassemblé des preuves concrètes (indices des scènes maison-victime et archives-garde, ou équivalent trouvé en jeu) — il peut se montrer évasif ou orienter subtilement, jamais avouer ni se trahir grossièrement.",
    "Aucun PJ ne meurt de façon irréversible hors des jets de sauvegarde contre la mort déjà gérés par le serveur.",
    "Le ton reste sérieux du début à la fin : pas de PNJ ridicule, pas de situation comique — la gravité de la situation prime.",
  ],
  // Repli si `scenes` n'était pas exploité (compat format existant) — non
  // utilisé tant que `scenes` est présent (voir gm.js#buildEnrichedScenarioBlock).
  gmPrompt:
    "Frère Aldric, prêtre respecté de Val-Corbin, capture en secret des habitants les nuits sans lune pour nourrir une entité scellée sous sa chapelle (l'Œil Tari), croyant s'approcher d'une vérité divine. Les PJ doivent enquêter sur les disparitions, remonter jusqu'à la chapelle et mettre fin au rituel avant la prochaine nuit sans lune.",

  pregens: [
    {
      id: "garde-aldenne",
      class: "fighter",
      name: "Aldenne Corbeau",
      level: 1,
      abilityScores: { str: 16, dex: 13, con: 14, int: 8, wis: 12, cha: 10 },
      equipment: [
        { itemId: "longsword", quantity: 1, equipped: true },
        { itemId: "shield", quantity: 1, equipped: true },
        { itemId: "chain-mail", quantity: 1, equipped: true },
        { itemId: "handaxe", quantity: 2, equipped: false },
        { itemId: "explorers-pack", quantity: 1, equipped: false },
      ],
      personalQuest:
        "Son jeune frère Tomas a disparu il y a six nuits. Elle a quitté la garde de Val-Corbin — sa hiérarchie classait déjà l'affaire — pour le retrouver elle-même.",
    },
    {
      id: "clerc-mira",
      class: "cleric",
      name: "Sœur Mira",
      level: 1,
      abilityScores: { str: 10, dex: 10, con: 14, int: 10, wis: 16, cha: 12 },
      equipment: [
        { itemId: "mace", quantity: 1, equipped: true },
        { itemId: "studded-leather-armor", quantity: 1, equipped: true },
        { itemId: "priests-pack", quantity: 1, equipped: false },
        { itemId: "healers-kit", quantity: 1, equipped: false },
      ],
      // Cantrip dans knownSpells (toujours "connu", pas soumis à préparation) ;
      // preparedSpells = sous-emplacements réellement lançables aujourd'hui
      // (WIS +3, niveau 1 => 4). healing-word (soin en action bonus, phase 23),
      // cure-wounds (soin direct, [CIBLES SOIN:...]), bless (concentration,
      // phase 17), guiding-bolt (attaque à distance) — couvre plusieurs
      // mécaniques de sort d'un coup.
      knownSpells: ["sacred-flame"],
      preparedSpells: ["healing-word", "cure-wounds", "bless", "guiding-bolt"],
      personalQuest:
        "Envoyée par son ordre après des rumeurs de rituel interdit près de Val-Corbin. Elle se méfie de l'appui trop empressé du prêtre local, Frère Aldric, sans savoir encore pourquoi.",
    },
    {
      id: "voleur-silas",
      class: "rogue",
      name: "Silas",
      level: 1,
      abilityScores: { str: 8, dex: 16, con: 13, int: 13, wis: 10, cha: 12 },
      equipment: [
        { itemId: "rapier", quantity: 1, equipped: true },
        { itemId: "shortbow", quantity: 1, equipped: false },
        { itemId: "leather-armor", quantity: 1, equipped: true },
        { itemId: "burglars-pack", quantity: 1, equipped: false },
        { itemId: "potion-of-healing", quantity: 1, equipped: false },
      ],
      personalQuest:
        "A grandi à Val-Corbin, en connaît chaque ruelle et chaque cachette. Un vieil ami d'enfance fait partie des six disparus.",
    },
    {
      id: "mage-bram",
      class: "wizard",
      name: "Bram",
      level: 1,
      abilityScores: { str: 8, dex: 13, con: 12, int: 16, wis: 12, cha: 10 },
      equipment: [
        { itemId: "quarterstaff", quantity: 1, equipped: true },
        { itemId: "dagger", quantity: 1, equipped: false },
        { itemId: "scholars-pack", quantity: 1, equipped: false },
        { itemId: "component-pouch", quantity: 1, equipped: false },
      ],
      // spellsKnown = grimoire complet (6 sorts de départ, croît avec le
      // niveau) ; preparedSpells = sous-ensemble castable aujourd'hui (INT +3,
      // niveau 1 => 4). thunderwave (sauvegarde de zone, [CIBLES:...]),
      // magic-missile (attaque auto-réussie), mage-armor (buff personnel),
      // shield (défense réactive) — mage-armor et shield restent dans le
      // grimoire mais non préparés pour laisser un vrai choix tactique en jeu.
      spellsKnown: ["mage-armor", "magic-missile", "shield", "burning-hands", "thunderwave", "sleep"],
      preparedSpells: ["magic-missile", "thunderwave", "mage-armor", "sleep"],
      personalQuest:
        "Étudie les phénomènes occultes régionaux. A repéré, dans de vieux registres, une corrélation troublante entre les nuits sans lune et une légende locale sur \"l'Œil Tari\".",
    },
  ],

  // PNJ riches — voir docs/plans/scenarios-enrichis-scenes-pnj.md. `secret`
  // n'est jamais injecté au MJ avant la scène finale (chambre-rituelle).
  pnj: {
    elsa: {
      name: "Capitaine Elsa Rochenoire",
      role: "protagoniste",
      description: "Cheffe de la petite garde de Val-Corbin, débordée depuis les premières disparitions.",
      motivation: "Protéger ce qu'il reste du bourg, quitte à écarter d'abord les explications qui la dépassent (loups, bandits).",
      voice: "Directe, cassante, mais honnête — ne ménage pas ses mots avec les PJ si elle les sent peu sérieux.",
      relationships: "Connaît Frère Aldric depuis des années, ne le soupçonne absolument pas.",
      etatInitial: "Coopérative mais pressée par le manque d'effectifs — penche encore pour une explication naturelle (loups, bandits de montagne).",
    },
    aldric: {
      name: "Frère Aldric",
      role: "antagoniste",
      description: "Prêtre de la chapelle de Val-Corbin depuis quinze ans, figure rassurante et respectée du bourg.",
      motivation: "Croit se rapprocher d'une vérité divine en nourrissant l'Œil Tari de victimes — aveuglé par les visions que le rituel lui procure, il ne se voit pas comme un meurtrier.",
      voice: "Chaleureux, mesuré, presque paternel. Ne ment jamais frontalement aux PJ — il élude, oriente subtilement, change de sujet.",
      relationships: "Proche de tout le village, en particulier de la Capitaine Elsa, qui lui fait une confiance totale.",
      etatInitial: "Se présente aux PJ comme un allié empressé de les aider dans leur enquête.",
      secret:
        "Capture des habitants les nuits sans lune pour nourrir une entité ancienne scellée sous la chapelle (l'Œil Tari), via un réseau de galeries minières désaffectées. Ne doit jamais être exposé avant que les PJ n'aient des preuves tangibles — voir LIMITES.",
    },
    yvenne: {
      name: "Yvenne",
      role: "neutre",
      description: "Mère de Tomas, l'un des six disparus, effondrée depuis sa disparition.",
      motivation: "Veut simplement qu'on retrouve son fils, vivant ou mort — se moque des explications, seulement des résultats.",
      voice: "Brisée, suppliante, parle par bribes.",
      relationships: "Connaît tout le village, y compris Aldric, à qui elle a demandé une bénédiction sans succès apparent.",
      etatInitial: "En larmes, prête à tout raconter à qui promet de l'aide sincère.",
    },
    nils: {
      name: "Nils le Forgeron",
      role: "marchand",
      description: "Tient la seule forge et échoppe de Val-Corbin — armes, armures basiques, quelques fournitures et potions.",
      motivation: "Rester en dehors de tout ça, vendre à qui paie, ne pas se mêler des affaires de la chapelle ou de la garde.",
      voice: "Bourru, peu bavard, répond par phrases courtes.",
      relationships: "Neutre avec tout le monde, y compris Aldric.",
      etatInitial: "Ouvert au commerce, un peu méfiant face aux questions qui ne concernent pas ses marchandises.",
    },
  },

  // Réseau de scènes : hub (auberge) + deux pistes d'enquête indépendantes
  // (ordre libre) + galeries + chambre finale, verrouillées par `requires`.
  scenes: [
    {
      id: "auberge-val-corbin",
      title: "L'Auberge de la Dernière Chandelle",
      briefing:
        "Le cœur de Val-Corbin : quelques habitants inquiets, la Capitaine Elsa qui tente de rassurer sans grande conviction, et parfois Frère Aldric qui passe saluer tout le monde avec sa bienveillance habituelle. C'est ici que les PJ apprennent l'essentiel des rumeurs et décident par où commencer.",
      location: "Auberge de la Dernière Chandelle, place centrale de Val-Corbin",
      localObjective: "Recueillir les premières rumeurs sur les disparitions et choisir une piste d'enquête.",
      pnjPresent: ["elsa", "aldric"],
      requires: [],
      transitionHint:
        "Lieu toujours accessible entre les scènes, jamais résolu en tant que tel. Depuis ici : [SCÈNE:maison-victime] (parler à Yvenne) et [SCÈNE:archives-garde] (consulter les registres avec Elsa) sont deux pistes indépendantes, dans l'ordre choisi par les joueurs. Nils peut être sollicité ici via [BOUTIQUE:echoppe-nils].",
    },
    {
      id: "maison-victime",
      title: "Chez Yvenne",
      briefing:
        "Une maison modeste, en désordre depuis la disparition de Tomas. Yvenne raconte la dernière soirée de son fils — sorti tard, une nuit sans lune, jamais rentré. Un examen attentif (jet d'Investigation) derrière la maison, près du puits, révèle un bout de tissu sombre déchiré, marqué d'un symbole en spirale inconnu.",
      location: "Maison d'Yvenne, quartier bas de Val-Corbin",
      localObjective: "Recueillir le témoignage d'Yvenne et trouver l'indice matériel près du puits.",
      pnjPresent: ["yvenne"],
      requires: [],
      transitionHint:
        "Une fois le témoignage recueilli et le tissu trouvé/interprété (jet d'Investigation ou de Religion réussi, ou déduction jouée par les joueurs), poser [SCÈNE RÉSOLUE:maison-victime].",
    },
    {
      id: "archives-garde",
      title: "Le Poste de Garde",
      briefing:
        "Les registres de la garde, tenus par Elsa, montrent que ce n'est pas la première vague de disparitions à Val-Corbin — un motif similaire est déjà survenu il y a une génération, toujours les nuits sans lune, toujours des habitants vivant près de la chapelle, bâtie sur d'anciennes galeries minières désaffectées.",
      location: "Poste de garde, à côté de l'auberge",
      localObjective: "Convaincre Elsa de montrer les registres (ou les consulter à son insu) et établir le lien entre nuits sans lune, chapelle et anciennes galeries.",
      pnjPresent: ["elsa"],
      requires: [],
      transitionHint:
        "Une fois le lien établi entre les disparitions et les galeries sous la chapelle, poser [SCÈNE RÉSOLUE:archives-garde].",
    },
    {
      id: "entree-tunnels",
      title: "Les Galeries sous la Chapelle",
      briefing:
        "Une entrée dissimulée derrière la chapelle, à peine visible, descend vers d'anciennes galeries minières. Deux ou trois adeptes du culte d'Aldric montent une garde discrète mais réelle à l'entrée.",
      location: "Galeries minières désaffectées, sous la chapelle de Val-Corbin",
      localObjective: "Franchir ou contourner la garde pour descendre vers la source du rituel.",
      pnjPresent: [],
      requires: ["maison-victime", "archives-garde"],
      transitionHint:
        "Combat simple contre 2-3 gardes du culte (id monstre \"cultist\"). Une fois la garde neutralisée, convaincue ou contournée, poser [SCÈNE RÉSOLUE:entree-tunnels]. Avant de pousser plus loin vers la chambre rituelle, propose explicitement aux joueurs un moment de répit (repos court) — l'entrée sécurisée est un lieu plausible pour souffler avant l'affrontement final.",
    },
    {
      id: "chambre-rituelle",
      title: "La Chambre de l'Œil Tari",
      briefing:
        "Une vaste salle taillée dans la roche. Les six disparus, enchaînés mais vivants, entourent un sceau ancien qui commence à se craqueler et à luire. Frère Aldric, au centre, achève son rituel — serein, presque en transe, pas encore conscient d'avoir été découvert.",
      location: "Chambre rituelle, au plus profond des galeries",
      localObjective: "Interrompre le rituel, décider du sort des captifs et d'Aldric.",
      pnjPresent: ["aldric"],
      requires: ["entree-tunnels"],
      transitionHint:
        "Scène finale, combat parfois tactique : Aldric (bloc \"cult-fanatic\" ou \"priest\"), épaulé d'1-2 adeptes (\"cultist\"/\"acolyte\"). Les six captifs enchaînés sont une complication tactique — les libérer coûte du temps et des actions, les laisser trop longtemps expose à ce qu'Aldric en sacrifie un. Selon l'issue, choisis la balise de fin appropriée parmi celles définies ci-dessous.",
    },
  ],

  // Fins multiples — voir balise [FIN:id_fin] (docs/plans/scenarios-enrichis-scenes-pnj.md).
  endings: [
    {
      id: "victoire-totale",
      type: "victoire",
      message: "🏆 Le rituel est interrompu, les six captifs sont sauvés et Aldric est arrêté ou vaincu — Val-Corbin peut enfin faire son deuil et se reconstruire.",
    },
    {
      id: "victoire-partielle",
      type: "victoire",
      message: "⚔️ Le rituel est interrompu et les captifs sont sauvés, mais Aldric parvient à fuir dans les profondeurs des galeries — l'Œil Tari reste scellé, pour l'instant.",
    },
    {
      id: "echec",
      type: "echec",
      message: "💀 Le rituel s'achève avant que les PJ ne l'interrompent — l'Œil Tari s'éveille sous Val-Corbin. Personne au village ne sait encore ce que cela signifie pour la suite.",
    },
  ],

  // Marchand — Nils, à l'auberge/forge (scène hub), voir docs/adr/systemes_jeu_multiples/28-phase-28-marchand.md.
  merchants: [
    {
      id: "echoppe-nils",
      pnjId: "nils",
      stock: [
        { itemId: "torch", price: { quantity: 1, unit: "cp" }, quantity: null },
        { itemId: "rope-hempen-50-feet", price: { quantity: 1, unit: "gp" }, quantity: 5 },
        { itemId: "lantern-hooded", price: { quantity: 5, unit: "gp" }, quantity: 4 },
        { itemId: "crossbow-light", price: { quantity: 25, unit: "gp" }, quantity: 2 },
        { itemId: "shortsword", price: { quantity: 10, unit: "gp" }, quantity: 3 },
        { itemId: "potion-of-healing", price: { quantity: 50, unit: "gp" }, quantity: 3 },
      ],
    },
  ],
};
