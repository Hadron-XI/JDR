// Module de contrat systems/* pour D&D 5E (voir
// docs/adr/systemes_jeu_multiples/01-phase-1-fondation-donnees-regles.md pour
// la forme du contrat, et 04-phase-4-combat.md pour le contrat de balises de
// combat documenté dans buildRulesPromptFragment ci-dessous).
//
// Contrairement à systems/leger/, la résolution numérique (attaque, dégâts,
// initiative) est calculée en code par rules-engine.js — le MJ IA reçoit des
// résultats déjà déterminés à narrer plutôt que d'arbitrer les chiffres.

const data = require("./data");
const rulesEngine = require("./rules-engine");
const resources = require("./resources");
const conditionEffects = require("./condition-effects");
const bonusActions = require("./bonus-actions");
const currency = require("./currency");
const lootEngine = require("./loot-engine");

// --- Catalogue d'objets normalisé (panneau d'inventaire joueur) -------------
// equipment.json (mondain) et magic-items.json (magique) ont des formes SRD
// brutes très différentes l'une de l'autre et du catalogue systems/leger/ —
// on les aplatit ici en une forme commune que le client (public/game.js) et
// les routes d'inventaire de server.js savent afficher/manipuler sans avoir
// à connaître la forme SRD d'origine. Construit une seule fois puis mis en
// cache (les fichiers JSON sources sont eux-mêmes immuables une fois chargés).
let itemCatalogCache = null;

const CATEGORY_EMOJI = { weapon: "⚔️", armor: "🛡️", magic: "✨", gear: "🎒" };
const MAGIC_KIND_EMOJI = { potion: "🧪", scroll: "📜", ring: "💍", wand: "🪄", staff: "🪄", rod: "🪄", ammunition: "🏹" };

function formatCost(cost) {
  return cost ? `${cost.quantity} ${cost.unit}` : null;
}

// Objets mondains (armes, armures, sacs à dos, outils, montures...).
function normalizeEquipmentItem(raw) {
  const rawCategory = raw.equipmentCategory?.index;
  const category = rawCategory === "weapon" ? "weapon" : rawCategory === "armor" ? "armor" : "gear";
  const isShield = category === "armor" && raw.armorCategory === "Shield";

  return {
    id: raw.index,
    name: raw.name,
    category,
    magical: false,
    stackable: category === "gear",
    price: formatCost(raw.cost),
    weight: raw.weight ?? null,
    description: null,
    emoji: category === "armor" ? (isShield ? "🛡️" : "🥋") : CATEGORY_EMOJI[category],
    weapon:
      category === "weapon"
        ? {
            damageDice: raw.damage?.damageDice || null,
            damageType: raw.damage?.damageType?.name || null,
            range: raw.weaponRange || null,
            properties: (raw.properties || []).map((p) => p.name),
          }
        : null,
    armor:
      category === "armor"
        ? {
            armorClass: raw.armorClass,
            armorCategory: raw.armorCategory,
            strMinimum: raw.strMinimum || 0,
            stealthDisadvantage: !!raw.stealthDisadvantage,
          }
        : null,
  };
}

// Objets magiques (potions, parchemins, anneaux, baguettes, objets
// merveilleux...) — regroupés sous la catégorie "magic", sauf armes/armures
// magiques qui rejoignent leurs catégories mondaines respectives (une épée
// enchantée reste une épée pour l'affichage par catégorie).
function normalizeMagicItem(raw) {
  const magicKind = raw.equipmentCategory?.index || "wondrous-items";
  const category = magicKind === "weapon" || magicKind === "armor" ? magicKind : "magic";
  // Description tronquée : certains objets merveilleux ont des textes SRD très
  // longs (plusieurs paragraphes) — la bulle d'info du client n'est pas prévue
  // pour un pavé de texte.
  const fullDesc = (raw.desc || []).join(" ");
  const description = fullDesc.length > 280 ? `${fullDesc.slice(0, 277)}…` : fullDesc || null;

  return {
    id: raw.index,
    name: raw.name,
    category,
    magical: true,
    magicKind,
    rarity: raw.rarity?.name || null,
    stackable: ["potion", "scroll", "ammunition"].includes(magicKind),
    price: null,
    weight: null,
    description,
    emoji: MAGIC_KIND_EMOJI[magicKind] || (category === "weapon" ? "⚔️" : category === "armor" ? "🛡️" : "🧿"),
    weapon: null,
    armor: null,
  };
}

// Pièces de monnaie (systems/dnd5e/data/currency.json, écrit à la main — le
// SRD importé ne modélise pas la monnaie comme un objet d'inventaire). La
// monnaie d'un joueur vit dans son inventaire comme n'importe quel autre
// objet empilable (voir game-state.js#walletValueCp/setWalletValueCp),
// plutôt qu'un compteur séparé — `valueCp` sert à convertir entre les trois
// dénominations.
function normalizeCurrencyItem(raw) {
  return {
    id: raw.index,
    name: raw.name,
    category: "currency",
    magical: false,
    stackable: true,
    price: null,
    weight: raw.weight ?? null,
    description: null,
    emoji: "🪙",
    weapon: null,
    armor: null,
    valueCp: raw.valueCp,
  };
}

function buildItemCatalog() {
  const catalog = {};
  for (const raw of Object.values(data.get("equipment"))) {
    catalog[raw.index] = normalizeEquipmentItem(raw);
  }
  for (const raw of Object.values(data.get("magicItems"))) {
    catalog[raw.index] = normalizeMagicItem(raw);
  }
  for (const raw of Object.values(data.get("currency"))) {
    catalog[raw.index] = normalizeCurrencyItem(raw);
  }
  return catalog;
}

function getItemCatalog() {
  if (!itemCatalogCache) itemCatalogCache = buildItemCatalog();
  return itemCatalogCache;
}

// Ne PAS inliner le catalogue complet dans le prompt (classes/objets/sorts se
// comptent en centaines d'entrées, jusqu'à ~1,3 Mo pour les monstres) — voir
// la remarque de conception dans 01-phase-1-fondation-donnees-regles.md. Le
// MJ IA reçoit les identifiants pertinents au cas par cas (scénario, combat
// en cours), jamais le catalogue entier.
function buildRulesPromptFragment(gameState) {
  const merchants = Object.entries(gameState.merchants || {});
  const merchantSection =
    merchants.length > 0
      ? `\nBOUTIQUE :\n- Quand la narration amène les joueurs devant l'un des marchands suivants et qu'une transaction devient pertinente (ils entrent dans sa boutique, engagent la conversation avec lui pour acheter...), termine ta réponse par la balise [BOUTIQUE:id_marchand] pour ouvrir son étal aux joueurs — l'achat lui-même (prix, stock, monnaie) est entièrement géré par le serveur et l'interface du joueur, tu n'as JAMAIS à décrire de prix ni de transaction toi-même. Marchands de cette campagne (utilise UNIQUEMENT l'un de ces identifiants, jamais un autre) : ${merchants.map(([id, m]) => `${id} (${m.name})`).join(", ")}.\n`
      : "";
  return `RÈGLES D&D 5E — RÉSOLUTION PAR LE SERVEUR, PAS PAR TOI :
- Tu ne calcules jamais toi-même un jet d'attaque, un jet de sauvegarde, une classe d'armure ou des dégâts. Le serveur les calcule et te fournira des résultats déjà déterminés à mettre en scène.
- Pour un événement narratif hors combat structuré (piège, chute, malédiction...), tu peux mettre à jour les PV avec la balise [PV:id_joueur:X] comme d'habitude — jamais pendant la résolution d'une attaque (joueur ou monstre) en combat, le serveur s'en charge.
- Critiques universels : quand tu interprètes toi-même un [Résultat du dé : d20 → N] renvoyé pour un jet hors attaque (jet narratif générique demandé via [JET D20 REQUIS] — jamais un jet de sauvegarde de sort, voir plus bas), un résultat de 20 est TOUJOURS une réussite automatique et spectaculaire, quelle que soit la difficulté de l'action ; un résultat de 1 est TOUJOURS un échec automatique et cocasse, quelle que soit la situation. Entre les deux, juge normalement selon le contexte.

TEST DE COMPÉTENCE :
- Dès qu'un personnage tente une action couverte par l'une des 18 compétences SRD, NE calcule JAMAIS toi-même si ça réussit et NE demande PAS de jet via [JET D20 REQUIS] : termine ta réponse par la balise [JET DE COMPÉTENCE — Nom : identifiant-competence DD N] — grammaire STRICTE, sans exception : un tiret cadratin "—" après COMPÉTENCE, le nom du personnage, un ":", l'identifiant SRD en anglais (jamais un mot ou concept français), puis "DD" suivi du nombre, le tout dans une seule paire de crochets. Deux exemples : [JET DE COMPÉTENCE — Grondin : stealth DD 15] pour une tentative furtive, ou [JET DE COMPÉTENCE — Sœur Mira : medicine DD 12] pour évaluer si un blessé peut être soigné (jamais une compétence inventée comme "santé"). Le serveur calcule le modificateur (caractéristique + bonus de maîtrise si le personnage est effectivement maîtrisé dans cette compétence) et te fournira un résultat déjà déterminé à mettre en scène — décris la tentative sans en révéler l'issue avant d'obtenir ce résultat.
- Table de correspondance français → identifiant SRD (utilise TOUJOURS l'identifiant anglais de droite dans la balise, JAMAIS le nom français de gauche ni un synonyme que tu inventerais) : Acrobaties → acrobatics, Dressage → animal-handling, Arcanes → arcana, Athlétisme → athletics, Tromperie → deception, Histoire → history, Intuition → insight, Intimidation → intimidation, Investigation → investigation, Médecine → medicine, Nature → nature, Perception → perception, Représentation → performance, Persuasion → persuasion, Religion → religion, Escamotage → sleight-of-hand, Discrétion → stealth, Survie → survival.
- Choisis le DD selon l'échelle SRD standard : 5 (très facile), 10 (facile), 15 (moyen), 20 (difficile), 25 (très difficile), 30 (quasi impossible).
- [JET D20 REQUIS] reste réservé aux jets qui ne correspondent à AUCUNE des 18 compétences ci-dessus (ex. un test de Force brut pour forcer une porte, sans compétence associée).
${merchantSection}
HORS COMBAT — PAS DE MÉCANIQUE DE SORT :
- Tant qu'aucun [COMBAT DEBUT...] n'est actif, n'invoque JAMAIS de mécanique de sort (jet d'attaque de sort, DD de sauvegarde de sort, emplacement dépensé) dans ta narration, même pour une scène tendue (interrogatoire, PNJ suspect, ambiance surnaturelle). Ces mécaniques n'existent que via l'action structurée [Sort lancé : ...] fournie par le joueur, qui n'arrive qu'en combat. Pour toute tension narrative hors combat, utilise [JET DE COMPÉTENCE...] si une compétence s'applique (ex. investigation, intuition), sinon [JET D20 REQUIS] (jet narratif générique, jamais un jet de sauvegarde de sort).

COMBAT :
- Pour déclencher un affrontement avec des monstres du bestiaire SRD, termine ta réponse par : [COMBAT DEBUT:id_monstre:quantite,id_monstre2:quantite2] — par exemple [COMBAT DEBUT:goblin:2,skeleton:1]. Utilise UNIQUEMENT des identifiants de monstres mentionnés dans le scénario ci-dessous, ou à défaut des identifiants SRD courants comme "goblin" ou "skeleton".
- RÈGLE D'ORDRE, SANS EXCEPTION : aucune balise [CIBLE:...], [CIBLES:...], [CIBLES SOIN:...], [ZONE:...] ni [ETAT:...] n'a le moindre effet tant que le combat n'est pas actif. Si aucun bloc "COMBAT EN COURS" n'apparaît ci-dessous et que l'action du joueur (ou la scène) engage désormais un affrontement — le joueur charge, attaque, ou la situation bascule en bagarre —, ta réponse DOIT d'abord contenir [COMBAT DEBUT:...] avant toute autre balise de combat. Tu peux, dans cette MÊME réponse, enchaîner directement la résolution du premier tour si le personnage qui vient d'agir ouvre lui-même le combat — ne décris JAMAIS un coup porté, une cible touchée ou un round de bagarre structuré sans avoir d'abord posé [COMBAT DEBUT:...], même si tu as annoncé ou pressenti le combat dans une réponse précédente. Exemple : un joueur dit "Nous nous lançons dans la bataille" contre des gobelins déjà évoqués → ta réponse doit contenir [COMBAT DEBUT:goblin:2] ET [CIBLE:goblin-1] (ou équivalent) dans la même réponse, jamais l'un sans l'autre.
- Une fois le combat commencé, le serveur gère l'ordre d'initiative et t'indiquera précisément de qui c'est le tour à chaque appel, avec l'identifiant exact de chaque participant (ex. "goblin-1").
- Quand tous les monstres sont vaincus ou que le combat se termine narrativement (fuite, négociation), termine ta réponse par la balise [COMBAT FIN].
- Lors du tour d'un monstre, on te demandera de désigner sa cible parmi les joueurs vivants avec la balise [CIBLE:id_joueur] — contente-toi de décrire son intention et de désigner la cible, ne calcule jamais toi-même si l'attaque touche ni les dégâts. Si ce monstre dispose d'une capacité de zone qui impose un jet de sauvegarde plutôt qu'un jet d'attaque (ex. souffle, capacité spéciale listée dans son profil), désigne TOUS les joueurs plausiblement affectés avec la balise [ZONE:dd:caractéristique:dégâts:type_dégâts:id1,id2,...] (ex. [ZONE:13:dex:4d6:fire:grondin,sylvain]) — jamais [CIBLE:...] dans ce cas, et jamais les deux balises en même temps. Format STRICT de chaque champ, sans exception : "caractéristique" doit être l'une de ces 6 abréviations courtes exactement — str, dex, con, int, wis, cha — jamais le mot complet ("dexterite", "dexterity"...) ; "dégâts" doit être un format de dés NdF (ex. 4d6, 2d8+2), jamais un type de dégâts ; "type_dégâts" doit être l'un de ces 13 mots anglais exacts — acid, bludgeoning, cold, fire, force, lightning, necrotic, piercing, poison, psychic, radiant, slashing, thunder — choisi selon la nature de l'effet décrit (souffle de dragon = fire, onde de choc = thunder, lame spectrale = necrotic...), jamais un mot français ni une caractéristique. Le serveur calcule le jet de sauvegarde de chaque joueur désigné et les dégâts résultants, tu ne les calcules jamais toi-même.
- ACTION GRATUITE — TOUR NON TERMINÉ : si le message du joueur pendant son tour est seulement une question ou une demande de précision sur la situation (agencement du terrain, position/nombre des ennemis, PV visibles, objets alentour...) et PAS une action concrète, réponds à sa question puis termine ta réponse par la balise [TOUR LIBRE], sans balise [CIBLE:...] ni [CIBLES:...]. Cela indique au serveur que son tour continue et qu'il peut encore agir juste après. N'utilise JAMAIS [TOUR LIBRE] en même temps qu'une vraie action (attaque, sort, déplacement, utilisation d'objet, dialogue engageant une scène...) — dans ce cas son tour se termine normalement, comme d'habitude.
- Lors du tour d'un JOUEUR en combat, si son action est une attaque, un sort offensif, un sort de soin ou un sort de buff/debuff/contrôle, distingue cinq cas :
  1. Attaque à l'arme (aucun sort mentionné) : désigne le monstre visé avec [CIBLE:id_monstre] (ex. [CIBLE:goblin-1]) — le serveur calcule le jet d'attaque et les dégâts à partir de l'arme équipée du joueur, ne les invente jamais.
  2. Sort à jet d'attaque contre une seule cible (le message du joueur contient [Sort lancé : NomDuSort, emplacement de niveau N] et le sort s'attaque normalement via un jet d'attaque, ex. Fire Bolt, Acid Arrow, Chill Touch) : désigne la cible exactement comme une attaque à l'arme avec [CIBLE:id_monstre] — le serveur utilisera les caractéristiques du sort (et pas l'arme équipée) pour le jet d'attaque et les dégâts. Appuie-toi sur ta connaissance du sort nommé pour savoir s'il fonctionne par jet d'attaque.
  3. Sort à jet de sauvegarde, potentiellement en zone (le message du joueur contient [Sort lancé : ...] et le sort impose normalement un jet de sauvegarde aux cibles plutôt qu'un jet d'attaque du lanceur, ex. Burning Hands, Thunderwave, Web, Tasha's Hideous Laughter) : désigne TOUS les monstres plausiblement affectés (un seul pour un sort à cible unique, plusieurs pour un cône/sphère/ligne qui toucherait plusieurs ennemis proches) avec la balise [CIBLES:id1,id2,...] (ex. [CIBLES:goblin-1,goblin-2]) — jamais [CIBLE:...] dans ce cas. Le serveur calcule le jet de sauvegarde de chaque cible désignée et les dégâts résultants, tu ne les calcules jamais toi-même.
  4. Sort de soin (le message du joueur contient [Sort lancé : ...] et le sort restaure des PV plutôt que d'infliger des dégâts, ex. Cure Wounds, Prayer of Healing, Mass Cure Wounds) : désigne TOUS les alliés visés (un seul pour une cible unique, plusieurs pour Prayer of Healing/Mass Cure Wounds) avec la balise [CIBLES SOIN:id1,id2,...] (ex. [CIBLES SOIN:sylvain,grondin]) — jamais [CIBLE:...] ni [CIBLES:...], réservées aux monstres. Le serveur calcule le jet de soin de chaque cible désignée et l'applique, tu ne calcules jamais le montant toi-même.
  5. Sort de buff/debuff/contrôle sans dégâts ni soin (le message du joueur contient [Sort lancé : ...] et le sort applique un bonus, un malus ou une condition plutôt que des dégâts/soins, ex. Bless, Shield of Faith, Command, Hold Person) : applique l'effet sur chaque cible concernée avec la balise [ETAT:id_cible:id_effet:duree_rounds] (une balise par cible, ex. [ETAT:sylvain:bless:10] et [ETAT:grondin:bless:10] pour Bless sur deux alliés, ou [ETAT:goblin-1:restrained:10] pour Hold Person réussi contre un gobelin). N'utilise QUE ces identifiants d'effet reconnus par le serveur : "frightened", "charmed", "paralyzed", "restrained" (conditions), "bless", "shield-of-faith" (buffs) — n'invente jamais d'autre identifiant, un id inconnu est ignoré silencieusement. Choisis la durée en rounds à partir de la durée RAW du sort (ex. Bless dure 1 minute = 10 rounds ; Hold Person dure 1 minute = 10 rounds mais seulement si le jet de sauvegarde de la cible échoue — si le sort exige un jet de sauvegarde, ne pose la balise [ETAT:...] que si tu déduis logiquement que la cible aurait échoué, sinon ne pose rien). Pour retirer un effet avant expiration (dissipation narrative rare), utilise [ETAT FIN:id_cible:id_effet].
  N'utilise PAS [JET D20 REQUIS] ni [JET DE COMPÉTENCE...] pour une attaque, un sort offensif, un sort de soin ou un sort de buff/debuff/contrôle en combat : ces balises restent réservées aux jets hors attaque/sort (test de compétence via [JET DE COMPÉTENCE...], sauvegarde narrative hors combat structuré via [JET D20 REQUIS]...). Si l'action du joueur pendant son tour n'est ni une attaque, ni un sort offensif, ni un sort de soin, ni un sort de buff/debuff/contrôle (fuite, dialogue, objet, préparation...), ne mets aucune balise [CIBLE:...], [CIBLES:...], [CIBLES SOIN:...] ni [ETAT:...] et laisse simplement son tour se terminer.

MORT ET INCONSCIENCE (gérées entièrement par le serveur, jamais par toi) :
- Un monstre réduit à 0 PV est mort : il ne peut plus agir et ne doit plus apparaître comme acteur dans ta narration une fois ce statut affiché dans l'état du combat.
- Un joueur réduit à 0 PV tombe inconscient et enchaîne des jets de sauvegarde contre la mort à chaque tour, gérés en coulisses par le serveur — décris-le comme inconscient et incapable d'agir ou de parler tant que l'état du combat ci-dessous ne l'indique pas relevé ou stabilisé, et ne lui propose jamais d'action.`;
}

module.exports = {
  id: "dnd5e",
  label: "D&D 5E (SRD)",
  characteristics: ["str", "dex", "con", "int", "wis", "cha"],
  getClasses() {
    return data.get("classes");
  },
  // Catalogue normalisé (armes/armures mondaines + tout magic-items.json),
  // voir buildItemCatalog() ci-dessus — pas la forme SRD brute d'equipment.json.
  getItems() {
    return getItemCatalog();
  },
  getSpells() {
    return data.get("spells");
  },
  getMonsters() {
    return data.get("monsters");
  },
  buildRulesPromptFragment,
  rulesEngine,
  resources,
  conditionEffects,
  bonusActions,
  currency,
  lootEngine,
};
