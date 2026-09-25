// Maître du Jeu IA — appels au fournisseur MJ actif (Claude ou Ollama, voir
// mj-providers/) + parsing des balises de réponse.

const mjProviders = require("./mj-providers");
const {
  gameState,
  saveState,
  startCombat,
  endCombat,
  applyCombatDamage,
  computePlayerArmorClass,
  getActiveCombatParticipant,
  getEquippedWeapon,
  getOffhandWeapon,
  enterDyingState,
  clearDeathSaveState,
  syncCombatParticipantHp,
  applyHeal,
  breakConcentration,
  grantItem,
} = require("./game-state");
const legerSystem = require("./systems/leger");
const dnd5eSystem = require("./systems/dnd5e");
const dnd5eData = require("./systems/dnd5e/data");
const dnd5eRules = require("./systems/dnd5e/rules-engine");
const dnd5eSubclassFeatures = require("./systems/dnd5e/subclass-features");
const dnd5eReactions = require("./systems/dnd5e/reactions");

const ITEMS = legerSystem.getItems();

const MAX_TOKENS = 1024;

// Bornage de l'historique brut envoyé à Claude — au-delà de HISTORY_CONDENSE_AT
// messages, les plus anciens sont condensés dans gameState.historySummary et
// retirés de gameState.history (voir maybeCondenseHistory()).
const HISTORY_KEEP_RECENT = 16;
const HISTORY_CONDENSE_AT = 24;
const SUMMARY_MAX_TOKENS = 500;

// Collecteur du détail mécanique de combat pour le mode développeur (panneau
// de log côté client, voir server.js#broadcastDevLog) — null si devMode est
// désactivé, auquel cas traceCombat() est un no-op sans aucun coût. Réarmé au
// début d'askGM()/resolveMonsterTurn() (un tableau par tour), alimenté par
// quelques appels ciblés dans resolvePlayerAttack/resolvePlayerSpellSave/
// resolveMonsterAreaSave/resolvePlayerSpellHeal/resolveMonsterTurn, juste
// après les calculs déjà faits par ces fonctions (aucun recalcul).
let devCombatSteps = null;
function traceCombat(step) {
  if (devCombatSteps) devCombatSteps.push(step);
}

// Construit la trace pour gameState.lastDevTrace (voir plus haut) — factorisé
// car resolveMonsterTurn() a plusieurs points de sortie (cible désignée
// invalide, pas d'action exploitable, jet de sauvegarde de zone...).
function buildDevTrace(kind, userMessage, text) {
  if (!gameState.devMode) return null;
  return {
    kind,
    userMessage,
    responseText: text,
    volatileSystemBlock: gameState.systemId === "dnd5e" ? buildDnd5eSystemVolatileBlock() : null,
    combat: devCombatSteps,
  };
}

// Construit le tableau de blocs `systemBlocks` ({text, cache})[] consommé par
// le fournisseur MJ actif (voir mj-providers/, complete()). Aiguille selon le
// système actif — la branche léger produit un texte inchangé caractère pour
// caractère par rapport à avant l'introduction de dnd5e (non-régression),
// juste enveloppé dans un bloc unique.
//
// dnd5e : séparé en deux blocs pour que le cache de prompt (cache_control,
// géré en interne par mj-providers/anthropic.js) reste valide pendant un
// combat. Le bloc stable (roster sans PV/CA, scénario, style, règles, format
// de réponse) porte cache: true et ne change quasi jamais en combat. Le bloc
// volatile (PV/CA par joueur + état du combat) change à presque chaque tour
// et est volontairement laissé hors cache — son volume est faible, le
// facturer plein tarif à chaque appel est préférable à invalider tout le
// préfixe caché. Ollama n'a pas de notion de cache : les deux blocs sont
// simplement concaténés (voir mj-providers/ollama.js). Voir
// docs/plans/optimisation-cache-prompt-combat.md.
function buildSystemPrompt() {
  if (gameState.systemId === "dnd5e") {
    const blocks = [{ text: buildDnd5eSystemStableBlock(), cache: true }];
    const volatile = buildDnd5eSystemVolatileBlock();
    if (volatile) blocks.push({ text: volatile, cache: false });
    return blocks;
  }
  return [{ text: buildLegerSystemPrompt(), cache: true }];
}

// Bloc scénario enrichi (ton/contexte/objectif/limites + scène courante +
// PNJ), voir docs/plans/scenarios-enrichis-scenes-pnj.md — injecté à la
// place de gmPrompt brut quand scenario.scenes est présent, dans
// buildLegerSystemPrompt() ET buildDnd5eSystemStableBlock(). Injection en 3
// couches (décision validée du plan) : toujours-injecté (compact) / scène
// courante uniquement (fiches PNJ présentes en détail) / bible jamais
// injectée (secrets, lore étendu — reste dans le fichier scénario comme
// documentation). PNJ absents de la scène courante : index one-liner
// seulement, jamais leur fiche complète — c'est ce qui évite l'explosion de
// contexte visée par ce chantier.
function buildEnrichedScenarioBlock(scenario, progress) {
  const pnj = scenario.pnj || {};
  const scenes = scenario.scenes || [];
  const currentScene = scenes.find((s) => s.id === progress.currentSceneId) || null;
  // Scènes verrouillées (requires non satisfait) : absentes du prompt, pas
  // même mentionnées comme "verrouillées" (voir décision du plan).
  const accessibleScenes = scenes.filter((s) =>
    (s.requires || []).every((req) => progress.resolvedScenes.includes(req)),
  );

  const alwaysBlock = [
    scenario.tone ? `TON : ${scenario.tone}` : null,
    scenario.context?.world || scenario.context?.place
      ? `CONTEXTE : ${[scenario.context?.world, scenario.context?.place].filter(Boolean).join(" — ")}`
      : null,
    scenario.objective ? `OBJECTIF : ${scenario.objective}` : null,
    scenario.limits?.length
      ? `LIMITES (règles dures non négociables) :\n${scenario.limits.map((l) => `- ${l}`).join("\n")}`
      : null,
  ]
    .filter(Boolean)
    .join("\n\n");

  // secret n'est jamais injecté ici — reste dans le fichier scénario comme
  // documentation tant qu'aucune scène de révélation ne l'exige (mécanisme de
  // révélation explicite hors scope de cette itération, voir le plan).
  const describePnj = (id, full) => {
    const p = pnj[id];
    if (!p) return null;
    if (!full) return `- ${p.name} (${p.role})`;
    const etat = progress.pnjState[id]?.etatActuel || p.etatInitial;
    return `- ${p.name} (${p.role}) : ${p.description || ""}${p.motivation ? ` Motivation : ${p.motivation}.` : ""}${p.voice ? ` Voix : ${p.voice}.` : ""}${p.relationships ? ` Relations : ${p.relationships}.` : ""}${etat ? ` État actuel : ${etat}.` : ""}`;
  };

  const scenePnjIds = new Set(currentScene?.pnjPresent || []);
  const presentPnjBlock = [...scenePnjIds]
    .map((id) => describePnj(id, true))
    .filter(Boolean)
    .join("\n");
  const otherPnjBlock = Object.keys(pnj)
    .filter((id) => !scenePnjIds.has(id))
    .map((id) => describePnj(id, false))
    .filter(Boolean)
    .join("\n");

  const sceneBlock = currentScene
    ? `SCÈNE ACTUELLE (id: ${currentScene.id}) — ${currentScene.title} :\n${currentScene.briefing}${currentScene.location ? `\nLieu : ${currentScene.location}` : ""}${currentScene.localObjective ? `\nObjectif local : ${currentScene.localObjective}` : ""}${currentScene.transitionHint ? `\nIndication de transition : ${currentScene.transitionHint}` : ""}`
    : "";

  const accessibleList = accessibleScenes.length
    ? `SCÈNES ACCESSIBLES DEPUIS ICI — utilise [SCÈNE:id] pour y emmener les joueurs, et [SCÈNE RÉSOLUE:id] une fois un lieu/objectif résolu (peut être différent du lieu où tu navigues) :\n${accessibleScenes.map((s) => `- ${s.id} : ${s.title}`).join("\n")}\nSi un joueur demande explicitement à se rendre dans l'un de ces lieux, honore sa demande directement (émets [SCÈNE:id] tout de suite) — ce n'est pas une téléportation injustifiée, c'est une transition normale, même sans scène intermédiaire jouée.`
    : "";

  return [
    alwaysBlock,
    sceneBlock,
    presentPnjBlock ? `PNJ PRÉSENTS DANS CETTE SCÈNE :\n${presentPnjBlock}` : "",
    otherPnjBlock ? `AUTRES PNJ DE LA CAMPAGNE (index, pas de fiche complète tant qu'ils ne sont pas dans la scène courante) :\n${otherPnjBlock}` : "",
    accessibleList,
    // [PNJ:id:note] : consigne d'usage, sinon le MJ n'a aucune raison de
    // savoir que cette balise existe (contrairement aux balises de combat,
    // toujours décrites dans buildRulesPromptFragment).
    "Pour faire évoluer un PNJ (ex. attitude changée, information révélée), termine ta réponse par [PNJ:id:note décrivant son nouvel état].",
  ]
    .filter(Boolean)
    .join("\n\n");
}

function buildLegerSystemPrompt() {
  const players = Object.values(gameState.players);
  const playerDescs = players
    .map((p) => {
      const stats = Object.entries(p.stats)
        .map(([k, v]) => `${k.slice(0, 3).toUpperCase()} ${v}`)
        .join(", ");
      const equippedDesc = (p.inventory || [])
        .filter((inst) => inst.equipped)
        .map((inst) => {
          const it = ITEMS[inst.itemId];
          if (!it) return null;
          if (it.category === "arme") return `${it.name} (dégâts ${it.damageAmount} ${it.damageType})`;
          if (it.category === "armure") return `${it.name} (réduction ${it.damageReduction})`;
          if (it.category === "anneau") return `${it.name} (${it.effect})`;
          return it.name;
        })
        .filter(Boolean)
        .join(", ");
      return `- ${p.name} joue le ${p.character} ${p.emoji} (${stats}, PV ${p.maxHp}) — faille : ${p.flaw || "inconnue"}${equippedDesc ? ` — équipé : ${equippedDesc}` : ""}`;
    })
    .join("\n");

  const rollNames = players.map((p) => p.name).join("/");

  const scenario = gameState.scenario || {};

  return `Tu es le Maître du Jeu d'un jeu de rôle médiéval-fantastique textuel coopératif à ${players.length} joueur(s).
Le scénario s'appelle "${scenario.title || "Aventure inconnue"}".

PERSONNAGES :
${playerDescs}

${gameState.historySummary ? `RÉSUMÉ DES ÉVÉNEMENTS PRÉCÉDENTS :\n${gameState.historySummary}\n` : ""}
SCÉNARIO :
${scenario.scenes ? buildEnrichedScenarioBlock(scenario, gameState.scenarioProgress) : (scenario.gmPrompt || "")}

STYLE NARRATIF :
- Ton décalé, absurde, humoristique mais sans être lourd
- Les ennemis sont pathétiques mais vaguement dangereux
- Rigobert est dramatique, incompétent, susceptible
- Exploite les failles comiques des personnages à chaque occasion
- Décris les échecs de manière hilarante
- Les jets de dés ratés donnent lieu à des situations humiliantes mais sans danger mortel

${legerSystem.buildRulesPromptFragment(gameState)}

FIN DE PARTIE :
Quand la cloche est récupérée, termine ta réponse par la balise : [FIN]

FORMAT DE RÉPONSE :
- Narration vivante, 3-6 phrases maximum par réponse pour rester dynamique
- Si un jet est requis, dis-le à la fin : "[JET D20 REQUIS — ${rollNames}]"
- Reste cohérent avec le résumé et l'historique récent de la partie`;
}

// Décrit l'état du combat en cours (vide hors combat) pour que le MJ IA
// connaisse l'ordre d'initiative et le tour actif sans avoir à le déduire.
function buildCombatStatusBlock() {
  const combat = gameState.combat;
  if (!combat.active) return "";
  const lines = combat.participants.map((p) => {
    const current = combat.order[combat.currentIndex] === p.id;
    let status = "";
    if (p.kind === "monster" && p.hp <= 0) {
      status = " — mort, hors combat";
    } else if (p.kind === "player") {
      const player = gameState.players[p.id];
      if (player && !player.alive) status = " — mort";
      else if (player?.stable) status = " — inconscient, stabilisé";
      else if (player?.dying) status = " — inconscient, agonisant (jets de sauvegarde contre la mort en cours, gérés par le serveur)";
    }
    // Effets actifs (phase 16) — pour que le MJ sache qu'une cible est déjà
    // sous Bless/Entravé/etc. sans avoir à le déduire de l'historique.
    const effectsLabel = p.activeEffects?.length
      ? ` [${p.activeEffects.map((e) => `${e.label} (${e.roundsRemaining})`).join(", ")}]`
      : "";
    return `${current ? "→ " : "  "}${p.name} (id: ${p.id}, ${p.kind === "player" ? "joueur" : "monstre"}) — PV ${p.hp}/${p.hpMax}, CA ${p.ac}${status}${effectsLabel}${current ? " — TOUR ACTUEL" : ""}`;
  });
  return `COMBAT EN COURS — Round ${combat.round} :\n${lines.join("\n")}\n`;
}

// Bloc stable du system prompt dnd5e : tout ce qui ne change pas (ou très
// rarement) pendant un combat — roster sans PV/CA courants, résumé,
// scénario, style, règles, format de réponse. Porte le marqueur de cache
// (voir buildSystemPrompt()), doit donc rester identique d'un tour à l'autre
// en combat pour que la lecture de cache fonctionne.
function buildDnd5eSystemStableBlock() {
  const players = Object.values(gameState.players);
  const classesCatalog = dnd5eSystem.getClasses();
  const equipmentCatalog = dnd5eSystem.getItems();

  const playerDescs = players
    .map((p) => {
      const className = classesCatalog[p.classId]?.name || p.classId;
      const equippedDesc = (p.inventory || [])
        .filter((inst) => inst.equipped)
        .map((inst) => equipmentCatalog[inst.itemId]?.name)
        .filter(Boolean)
        .join(", ");
      // Features de sous-classe débloquées (phase 26) — texte SRD brut, aucune
      // mécanique câblée : le MJ peut en broder la narration mais aucun jet/
      // dégât/résistance n'en dépend côté serveur.
      const subclassFeaturesDesc = p.subclass
        ? dnd5eSubclassFeatures
            .subclassFeaturesUpToLevel(p.classId, p.subclass, p.level)
            .map((f) => `\n  • ${f.name} : ${f.desc.join(" ")}`)
            .join("")
        : "";
      return `- ${p.name}, ${className} niveau ${p.level}${p.subclass ? ` — sous-classe : ${p.subclass}` : ""}${equippedDesc ? ` — équipé : ${equippedDesc}` : ""}${p.personalQuest ? ` — quête personnelle : ${p.personalQuest}` : ""}${subclassFeaturesDesc}`;
    })
    .join("\n");

  const rollNames = players.map((p) => p.name).join("/");
  const scenario = gameState.scenario || {};

  return `Tu es le Maître du Jeu d'une campagne de jeu de rôle médiéval-fantastique D&D 5E textuelle et coopérative à ${players.length} joueur(s).
La campagne s'appelle "${scenario.title || "Campagne sans titre"}".

PERSONNAGES :
${playerDescs}

${gameState.historySummary ? `RÉSUMÉ DES ÉVÉNEMENTS PRÉCÉDENTS :\n${gameState.historySummary}\n` : ""}
SCÉNARIO :
${scenario.scenes ? buildEnrichedScenarioBlock(scenario, gameState.scenarioProgress) : (scenario.gmPrompt || "")}

STYLE NARRATIF :
- Ton médiéval-fantastique classique, immersif, avec du rythme dans les scènes d'action
- Les adversaires sont dangereux mais justes — pas de coup fourré arbitraire
- Décris les conséquences des jets de façon vivante, sans jamais inventer toi-même un résultat chiffré

${dnd5eSystem.buildRulesPromptFragment(gameState)}

FIN DE CAMPAGNE :
Si l'objectif de cette session/quête est atteint, tu peux terminer ta réponse par la balise [FIN].

FORMAT DE RÉPONSE :
- Narration vivante, 3-6 phrases maximum par réponse pour rester dynamique
- Si une action nécessite un jet couvert par une compétence SRD, utilise [JET DE COMPÉTENCE...] (voir plus haut) — jamais [JET D20 REQUIS] dans ce cas. Pour un jet réellement hors compétence (sauvegarde narrative, jet de caractéristique brut), dis-le à la fin : "[JET D20 REQUIS — ${rollNames}]"
- Reste cohérent avec le résumé et l'historique récent de la partie`;
}

// Bloc volatile du system prompt dnd5e : PV/CA courants de chaque joueur +
// état du combat en cours. Change à presque chaque tour en combat — jamais
// marqué pour le cache (voir buildSystemPrompt()), regénéré et facturé plein
// tarif à chaque appel, volume faible donc acceptable.
function buildDnd5eSystemVolatileBlock() {
  const players = Object.values(gameState.players);
  const pvCaLines = players
    .map((p) => `- ${p.name} : PV ${p.hp}/${p.maxHp}, CA ${computePlayerArmorClass(p)}`)
    .join("\n");
  const combatBlock = buildCombatStatusBlock();

  return `PV/CA ACTUELS DES PERSONNAGES :\n${pvCaLines}\n\n${combatBlock}`;
}

// --- Bornage de l'historique --------------------------------------------

/**
 * Condense les échanges les plus anciens dans gameState.historySummary et
 * tronque gameState.history aux HISTORY_KEEP_RECENT derniers messages, si le
 * seuil HISTORY_CONDENSE_AT est dépassé. Réduit le volume de tokens bruts
 * retraité à chaque tour pour les parties qui durent longtemps.
 */
async function maybeCondenseHistory() {
  if (gameState.history.length <= HISTORY_CONDENSE_AT) return;

  const toCondense = gameState.history.slice(0, gameState.history.length - HISTORY_KEEP_RECENT);
  const transcript = toCondense
    .map((m) => `${m.role === "user" ? "JOUEUR" : "MJ"} : ${m.content}`)
    .join("\n");

  const prompt = `Voici le résumé actuel de la partie (peut être vide) :
${gameState.historySummary || "(aucun résumé pour l'instant)"}

Voici les échanges suivants à intégrer :
${transcript}

Rédige un résumé condensé (10-15 lignes maximum) de l'ensemble de la partie jusqu'ici, en français, en conservant : les points d'intrigue importants, l'état des PV/objets/quêtes, le lieu actuel des personnages et la dernière transition de scène, et les faits marquants pour la cohérence narrative. Ne pas inclure de balises techniques ni de mise en forme, juste du texte.`;

  // Toujours résumé par Claude, quel que soit le fournisseur MJ actif pour la
  // narration — voir docs/plans/integration-mj-local-ollama.md : la qualité
  // du résumé (qui alimente tous les tours suivants via gameState.historySummary)
  // ne doit pas dépendre du modèle local choisi, et le volume d'appels reste
  // marginal (occasionnel, au-delà de HISTORY_CONDENSE_AT messages).
  const { text } = await mjProviders.anthropic.complete({
    messages: [{ role: "user", content: prompt }],
    maxTokens: SUMMARY_MAX_TOKENS,
  });

  gameState.historySummary = text.trim();
  gameState.history = gameState.history.slice(-HISTORY_KEEP_RECENT);

  console.log(`[CONDENSE] historique réduit à ${gameState.history.length} messages, résumé mis à jour`);
}

// --- Appel API -------------------------------------------------------------

/**
 * Demande au MJ une narration en réponse à une action joueur.
 * @param {string} action - le texte d'action saisi par le joueur
 * @param {object} player - l'objet joueur (state.players[id])
 * @param {{die: string, value: number} | null} diceResult
 * @param {{spell: object, slotLevel: number} | null} castSpell - sort
 * sélectionné structurellement (dnd5e), voir /action dans server.js — permet
 * à resolvePlayerAttack/resolvePlayerSpellSave de résoudre l'attaque avec les
 * caractéristiques du sort plutôt que l'arme équipée.
 * @param {boolean} recklessAttack - Attaque téméraire (Barbare, docs/adr/
 * classes/barbarian.md point 2) : avantage sur les attaques de mêlée de ce
 * tour, appliqué à CHAQUE itération de la boucle d'Attaque supplémentaire
 * (contrairement à smiteSlotLevel/stunningStrike, jamais consommé).
 * @returns {Promise<string>} la narration brute (avec balises)
 */
async function askGM(
  action,
  player,
  diceResult = null,
  castSpell = null,
  smiteSlotLevel = null,
  stunningStrike = false,
  recklessAttack = false,
  metamagic = null,
  hurlThroughHell = false,
) {
  await maybeCondenseHistory();
  devCombatSteps = gameState.devMode ? [] : null;

  let userMessage = `${playerActionLabel(player)} : ${action}`;
  if (diceResult) {
    userMessage += `\n[Résultat du dé : ${diceResult.die} → ${diceResult.value}]`;
  }
  // Résumé des PV de tous les joueurs pour que le MJ reste cohérent.
  const pvStatus = Object.values(gameState.players)
    .map((p) => `${p.name}: ${p.hp}/${p.maxHp}`)
    .join(" | ");
  userMessage += `\n[PV actuels — ${pvStatus}]`;

  const provider = mjProviders.getProvider(gameState.mjProviderId || "anthropic");
  const { text, usage } = await provider.complete({
    systemBlocks: buildSystemPrompt(),
    messages: [...gameState.history, { role: "user", content: userMessage }],
    maxTokens: MAX_TOKENS,
  });
  logProviderUsage(provider.id, usage);

  gameState.history.push({ role: "user", content: userMessage });
  gameState.history.push({ role: "assistant", content: text });

  const auraNarration = parseTags(text, castSpell, metamagic);
  saveState();

  let finalText = text + auraNarration;
  // Combat (dnd5e) : le MJ vient de désigner une/des cible(s) via
  // [CIBLE:...], [CIBLES:...] ou [CIBLES SOIN:...] pendant le tour de ce
  // joueur — voir resolvePlayerAttack() (arme ou sort à jet d'attaque, une
  // cible), resolvePlayerSpellSave() (sort à jet de sauvegarde, une ou
  // plusieurs cibles) et resolvePlayerSpellHeal() (sort de soin, phase 15).
  if (gameState.pendingPlayerAttack) {
    const { targetId } = gameState.pendingPlayerAttack;
    gameState.pendingPlayerAttack = null;
    // Attaque supplémentaire (Guerrier/Paladin/Rôdeur/Barbare/Moine, docs/adr/
    // classes/fighter.md chantier 4) — jamais sur une attaque de sort (RAW,
    // Extra Attack ne s'applique qu'à l'action Attaque à l'arme). Simplification
    // assumée : toutes les attaques visent la même cible que celle désignée
    // par le MJ ([CIBLE:...] ne porte qu'un seul id). smiteSlotLevel/
    // stunningStrike limités à la première itération : sans ce garde-fou, un
    // Paladin/Moine consommerait un emplacement de Châtiment divin ou un point
    // de Ki à CHAQUE attaque de la boucle plutôt qu'une seule fois par tour.
    const extraAttacks = castSpell ? 0 : dnd5eRules.extraAttacksFor(player.classId, player.level);
    for (let i = 0; i <= extraAttacks; i++) {
      // recklessAttack (Barbare, docs/adr/classes/barbarian.md point 2), à
      // l'inverse de smiteSlotLevel/stunningStrike : s'applique à CHAQUE
      // attaque du tour, pas seulement la première — RAW, l'avantage
      // s'applique à toutes les attaques de mêlée à la Force de ce tour, pas
      // une ressource consommée une fois.
      finalText += resolvePlayerAttack(
        player,
        targetId,
        castSpell,
        i === 0 ? smiteSlotLevel : null,
        i === 0 && stunningStrike,
        recklessAttack,
        metamagic,
        i === 0 && hurlThroughHell,
      );
    }
    // Sort jumelé (Twinned Spell, Ensorceleur, docs/adr/classes/sorcerer.md
    // chantier 2) — duplique la résolution sur une 2ᵉ cible, UNIQUEMENT sur
    // le chemin [CIBLE:...] (sort à jet d'attaque à cible unique), voir la
    // portée assumée dans le document source. metamagic.extraTargetId choisi
    // par le joueur (POST /action), pas désigné par le MJ.
    if (metamagic?.id === "twinned-spell" && metamagic.extraTargetId) {
      finalText += resolvePlayerAttack(player, metamagic.extraTargetId, castSpell, null, false, recklessAttack, null);
    }
  } else if (gameState.pendingPlayerSpellTargets) {
    const targetIds = gameState.pendingPlayerSpellTargets;
    gameState.pendingPlayerSpellTargets = null;
    finalText += resolvePlayerSpellSave(player, targetIds, castSpell, metamagic);
  } else if (gameState.pendingPlayerHealTargets) {
    const targetIds = gameState.pendingPlayerHealTargets;
    gameState.pendingPlayerHealTargets = null;
    finalText += resolvePlayerSpellHeal(player, targetIds, castSpell);
  } else if (gameState.pendingSkillCheck) {
    const { player: skillPlayerId, skillId, dc } = gameState.pendingSkillCheck;
    gameState.pendingSkillCheck = null;
    finalText += resolveGenericSkillCheck(gameState.players[skillPlayerId], skillId, dc);
    // Animation de dé cosmétique côté client (phase 5) : le vrai jet est déjà
    // résolu ci-dessus, ce d20 décoratif rediffusé en dice_roll (server.js)
    // préserve juste le ressort ludique du bouton de dé, sans influencer le résultat.
    gameState.lastSkillCheckRoll = { player: skillPlayerId, value: 1 + Math.floor(Math.random() * 20) };
  }

  gameState.lastDevTrace = buildDevTrace("player_turn", userMessage, text);

  return finalText;
}

/**
 * Première narration de la partie : pas d'action joueur, juste l'amorce.
 */
async function openingNarration() {
  const playerList = Object.values(gameState.players)
    .map((p) => playerRosterLabel(p))
    .join(", ");
  const userMessage = `[DÉBUT DE PARTIE — les joueurs connectés sont : ${playerList}. Décris le contexte et l'arrivée des héros au point de départ du scénario "${gameState.scenario?.title || ""}" et amorce l'aventure.]`;

  const provider = mjProviders.getProvider(gameState.mjProviderId || "anthropic");
  const { text, usage } = await provider.complete({
    systemBlocks: buildSystemPrompt(),
    messages: [{ role: "user", content: userMessage }],
    maxTokens: MAX_TOKENS,
  });
  logProviderUsage(provider.id, usage);

  gameState.history.push({ role: "user", content: userMessage });
  gameState.history.push({ role: "assistant", content: text });

  parseTags(text);
  saveState();

  gameState.lastDevTrace = buildDevTrace("opening", userMessage, text);

  return text;
}

// Libellé d'un joueur dans le message qu'il envoie au MJ. Léger : identique à
// avant l'introduction de dnd5e (non-régression). dnd5e : classe + niveau, la
// forme du joueur n'ayant ni `.character` ni `.emoji`.
function playerActionLabel(player) {
  if (gameState.systemId === "dnd5e") {
    const className = dnd5eSystem.getClasses()[player.classId]?.name || player.classId;
    return `${player.name} (${className} niveau ${player.level})`;
  }
  return `${player.name} (${player.character})`;
}

// Libellé d'un joueur dans la liste des héros présents (narration d'ouverture).
function playerRosterLabel(player) {
  if (gameState.systemId === "dnd5e") {
    const className = dnd5eSystem.getClasses()[player.classId]?.name || player.classId;
    return `${player.name} (${className} niveau ${player.level})`;
  }
  return `${player.name} (${player.character} ${player.emoji})`;
}

// Action d'attaque utilisable d'un monstre (systems/dnd5e/data/monsters.json).
// `actions[0]` n'est pas toujours une attaque : 148 des 334 monstres du
// dataset SRD listent "Multiattack" en première entrée (ex. bandit-captain,
// veteran, ogre-avec-multiattack...) — une action purement descriptive, sans
// `attackBonus` propre, qui renvoie le lecteur vers les attaques suivantes de
// la liste ("The veteran makes two melee attacks"). Prendre `actions[0]` tel
// quel donnait un jet d'attaque à `undefined + roll = NaN`, toujours raté
// (sauf 20 naturel) — bug distinct de monsterActionDamage ci-dessus, même
// symptôme en apparence ("le monstre ne fait jamais de dégâts"). Cette
// fonction retient la première action dotée d'un `attackBonus` numérique,
// qu'elle soit en position 0 ou non — RAW le premier choix listé après
// Multiattack est presque toujours celui décrit dans son texte. Aucune
// notion de "plusieurs attaques par tour" n'est modélisée (1 seule
// résolution par tour de monstre dans ce moteur, écart déjà assumé ailleurs)
// — repli sur l'attaque la plus forte, pas une simulation du multiattack RAW.
function firstAttackAction(monsterData) {
  return (monsterData?.actions || []).find((a) => typeof a.attackBonus === "number") || null;
}

// Dégâts d'une action de monstre (systems/dnd5e/data/monsters.json). La
// plupart des actions ont `damage[0].damageDice`/`damage[0].damageType`
// directement (ex. Scimitar du gobelin). Les armes à profil polyvalent
// (Épée longue, Lance, Quart de bâton...) sont représentées différemment
// dans le dataset SRD : `damage[0]` n'a alors ni damageDice ni damageType,
// seulement `{ choose: 1, from: { options: [...] } }` avec un profil par
// option ("One handed"/"Two handed") — un accès direct à `damage[0].damageDice`
// y renvoie `undefined`, d'où un jet d'attaque qui touche mais 0 dégât
// appliqué (bug constaté en jeu : Hobgoblin/Épée longue et 15 autres
// actions du dataset partagent cette forme, voir `grep -l "from.*options"`
// dans monsters.json). Aucune notion de main gauche/droite trackée pour les
// monstres ici : on retient toujours la première option (systématiquement
// le profil à une main dans le dataset, cohérent avec la valeur "Hit: X"
// citée en premier dans `desc`).
function monsterActionDamage(action) {
  const entry = action?.damage?.[0];
  if (!entry) return { damageDice: null, damageType: null };
  if (entry.damageDice) return { damageDice: entry.damageDice, damageType: entry.damageType?.index ?? null };
  const option = entry.from?.options?.[0];
  return { damageDice: option?.damageDice ?? null, damageType: option?.damageType?.index ?? null };
}

/**
 * Résout le tour d'un monstre en combat (dnd5e uniquement) : un seul appel
 * MJ IA pour la narration + la désignation de cible ([CIBLE:...] ou repli sur
 * le joueur vivant au moins de PV), puis le jet d'attaque et les dégâts sont
 * calculés en code (rules-engine) — jamais par le MJ IA. Voir
 * docs/adr/systemes_jeu_multiples/04-phase-4-combat.md.
 * @param {object} participant - gameState.combat.participants[i], kind==="monster"
 * @returns {Promise<string>} narration brute (avec balises) + résumé mécanique déterministe
 */
async function resolveMonsterTurn(participant) {
  await maybeCondenseHistory();
  devCombatSteps = gameState.devMode ? [] : null;

  const userMessage = `[TOUR DE COMBAT — ${participant.name}, PV ${participant.hp}/${participant.hpMax}] C'est le tour de ${participant.name}. Décris son action en 1-3 phrases et désigne sa cible parmi les joueurs vivants avec la balise [CIBLE:id_joueur]. Ne calcule ni jet d'attaque ni dégâts toi-même, le serveur s'en charge.`;

  const provider = mjProviders.getProvider(gameState.mjProviderId || "anthropic");
  const { text, usage } = await provider.complete({
    systemBlocks: buildSystemPrompt(),
    messages: [...gameState.history, { role: "user", content: userMessage }],
    maxTokens: MAX_TOKENS,
  });
  logProviderUsage(provider.id, usage);

  gameState.history.push({ role: "user", content: userMessage });
  gameState.history.push({ role: "assistant", content: text });

  // peut positionner gameState.pendingTarget via [CIBLE:...] ou
  // gameState.pendingMonsterAreaSave via [ZONE:...] ; auraNarration : Aura de
  // courage/dévotion du Paladin ayant bloqué un [ETAT:...] annoncé par le MJ
  // (docs/adr/classes/paladin.md) — reportée dans tous les points de sortie
  // ci-dessous, pas seulement le premier.
  const auraNarration = parseTags(text);

  // Effet de zone à jet de sauvegarde (phase 22) : prioritaire sur l'attaque
  // classique ci-dessous — un monstre qui utilise une capacité de zone ce
  // tour-ci ne fait pas aussi une attaque à l'arme le même tour.
  if (gameState.pendingMonsterAreaSave) {
    const areaSave = gameState.pendingMonsterAreaSave;
    gameState.pendingMonsterAreaSave = null;
    saveState();
    const resolved = text + auraNarration + resolveMonsterAreaSave(participant, areaSave.targetIds, areaSave);
    gameState.lastDevTrace = buildDevTrace("monster_turn", userMessage, text);
    return resolved;
  }

  const designatedId = gameState.pendingTarget;
  gameState.pendingTarget = null;
  // Cible désignée par le MJ : n'importe quel joueur encore vivant, y compris
  // inconscient à 0 PV (le MJ peut narrativement choisir d'achever un allié
  // à terre). Le repli heuristique ci-dessous reste volontairement plus
  // prudent et ne vise que des joueurs encore conscients (hp > 0), pour ne
  // pas systématiquement acharner l'IA sur un joueur déjà à terre par défaut.
  let target = gameState.combat.participants.find(
    (p) => p.id === designatedId && p.kind === "player" && gameState.players[p.id]?.alive,
  );
  if (!target) {
    target = gameState.combat.participants
      .filter((p) => p.kind === "player" && p.hp > 0)
      .sort((a, b) => a.hp - b.hp)[0];
  }

  saveState();

  if (!target) {
    gameState.lastDevTrace = buildDevTrace("monster_turn", userMessage, text);
    return text + auraNarration; // plus aucun joueur vivant à cibler
  }

  const monsterData = dnd5eData.get("monsters")[participant.monsterId];
  const action = firstAttackAction(monsterData);
  if (!action) {
    gameState.lastDevTrace = buildDevTrace("monster_turn", userMessage, text);
    return text + auraNarration;
  }

  // Effets actifs (phase 16) : symétrique de resolvePlayerAttack — un monstre
  // pourrait porter un débuff, un joueur ciblé peut avoir une CA effective
  // différente (ex. +2 Bouclier de la foi) ou accorder l'avantage aux
  // attaquants (ex. paralysé). Aucun sort/capacité monstre n'exploite encore
  // ces mods dans le périmètre audité, mais le mécanisme reste symétrique.
  const bonusDice = attackRollBonusDiceFor(participant.id);
  // État Invisible (docs/adr/classes/ranger.md) : désavantage à quiconque
  // attaque une cible invisible, avantage à un attaquant lui-même invisible —
  // symétrique de hasDisadvantageOnAttackRolls/grantsAdvantageToAttackers,
  // voir ces deux fonctions pour le détail des mods.
  // Protection (style de combat Guerrier, docs/adr/classes/fighter.md
  // chantier 5) — réaction cochée à l'avance (POST /reactions), même
  // principe qu'Esquive expéditive : désavantage à cette attaque si un AUTRE
  // joueur du combat (jamais la cible elle-même) a Protection active.
  // Simplification assumée et documentée dans fighter.md : aucune notion de
  // distance/positionnement dans ce moteur, s'applique donc à n'importe quel
  // autre joueur du combat, pas seulement un allié adjacent à 5 pieds.
  const protectionDef = dnd5eReactions.reactionDefinition("protection");
  const protector = Object.values(gameState.players).find(
    (p) => p.id !== target.id && (p.reactionsEnabled || []).includes("protection") && protectionDef.requires(p),
  );
  const disadvantage =
    hasDisadvantageOnAttackRolls(participant.id) || hasDisadvantageAttackingTarget(target.id) || !!protector;
  // Elusive (Voleur niveau 18, docs/adr/classes/rogue.md) — aucun attaquant
  // n'a l'avantage contre lui, SAUF s'il est incapable d'agir (mod
  // preventsAction actif sur lui-même, ex. étourdi/paralysé) — écrase
  // n'importe quelle source d'avantage normalement calculée ci-dessous,
  // jamais l'inverse (ne retire jamais un désavantage qu'il subirait).
  const targetPlayerForElusive = gameState.players[target.id];
  const isElusive =
    targetPlayerForElusive?.classId === "rogue" &&
    targetPlayerForElusive.level >= 18 &&
    !target.activeEffects?.some((e) => e.mods?.preventsAction);
  const advantage = !isElusive && (grantsAdvantageToAttackers(target.id) || hasPersistentAdvantageOnAttackRolls(participant.id));
  const targetAC = effectiveArmorClass(target);
  const attack = dnd5eRules.resolveAttackRoll({ attackBonus: action.attackBonus, targetAC, bonusDice, advantage, disadvantage });
  traceCombat({
    type: "attack_roll",
    attacker: participant.name,
    attackerLabel: action.name,
    target: target.name,
    attackBonus: action.attackBonus,
    advantage,
    disadvantage,
    bonusDice,
    roll: attack.roll,
    rollMode: attack.rollMode,
    bonusRoll: attack.bonusRoll,
    total: attack.total,
    targetAC,
    hit: attack.hit,
    critical: attack.critical,
  });
  const protectionLabel = protector ? ` (Protection — ${protector.name} impose le désavantage)` : "";
  const modeLabel = rollModeLabel(attack.rollMode);
  const bonusLabel = attack.bonusRoll ? `+${attack.bonusRoll}` : "";
  let mechanicalSummary;
  if (attack.hit) {
    const { damageDice, damageType } = monsterActionDamage(action);
    let damage = damageDice ? dnd5eRules.rollDice(damageDice, { critical: attack.critical }) : 0;
    const critLabel = attack.critical ? " 💥 Coup critique !" : "";
    // Type de dégâts (docs/adr/classes/barbarian.md point 1a) : dérivé côté
    // serveur depuis les données de monstre, jamais déclaré par le MJ IA —
    // transmis pour la résistance de Rage du Barbare (game-state.js#applyCombatDamage).

    // Esquive expéditive (Voleur, docs/adr/classes/rogue.md chantier
    // "Réactions") — réaction cochée à l'avance (POST /reactions), appliquée
    // automatiquement ici : réduit de moitié (arrondi au sol) les dégâts d'une
    // attaque touchée, 1×/round (gameState.combat.uncannyDodgeUsedThisTurn,
    // remis à zéro au passage à un nouveau round — game-state.js#advanceTurn).
    const targetPlayer = gameState.players[target.id];
    let uncannyDodgeLabel = "";
    const uncannyDodge = dnd5eReactions.reactionDefinition("uncanny-dodge");
    if (
      (targetPlayer?.reactionsEnabled || []).includes("uncanny-dodge") &&
      uncannyDodge.requires(targetPlayer) &&
      !gameState.combat.uncannyDodgeUsedThisTurn
    ) {
      damage = Math.floor(damage / 2);
      gameState.combat.uncannyDodgeUsedThisTurn = true;
      uncannyDodgeLabel = " (Esquive expéditive — dégâts réduits de moitié)";
    }

    // Déviation de projectiles (Moine, docs/adr/classes/monk.md chantier 4)
    // — réaction cochée à l'avance, même principe qu'Esquive expéditive
    // ci-dessus, mais réservée aux attaques à DISTANCE (aucun signal
    // structuré "ranged" dans les données de monstre — repli sur la
    // description RAW de l'action, "Ranged Weapon Attack"). Pas de garde
    // "1×/round" comme Esquive expéditive : RAW utilisable à chaque attaque
    // à distance subie, sans limite autre que le fait d'avoir une réaction
    // disponible par tour (non tracké davantage ici, cohérent avec
    // l'absence générale de suivi "réaction déjà utilisée ce tour").
    let deflectMissilesLabel = "";
    const isRangedMonsterAttack = /ranged/i.test(action.desc || "");
    const deflectMissiles = dnd5eReactions.reactionDefinition("deflect-missiles");
    if (
      isRangedMonsterAttack &&
      (targetPlayer?.reactionsEnabled || []).includes("deflect-missiles") &&
      deflectMissiles.requires(targetPlayer)
    ) {
      const dexMod = dnd5eRules.abilityModifier(targetPlayer.abilityScores?.dex ?? 10);
      const reduction = Math.max(0, dnd5eRules.rollDice("1d10") + dexMod + targetPlayer.level);
      const beforeReduction = damage;
      damage = Math.max(0, damage - reduction);
      deflectMissilesLabel = ` (Déviation de projectiles — dégâts réduits de ${beforeReduction - damage})`;
    }

    const result = applyCombatDamage(target.id, damage, { critical: attack.critical, damageType });
    traceCombat({
      type: "damage",
      attacker: participant.name,
      target: target.name,
      damage,
      damageType,
      amount: result?.amount ?? damage,
      hpAfter: target.hp,
      hpMax: target.hpMax,
      defeated: target.hp <= 0,
    });
    if (result?.downedHit) {
      mechanicalSummary = `\n\n🎲 ${participant.name} attaque ${target.name}, déjà inconscient, avec ${action.name}${modeLabel} : ${attack.roll}+${action.attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → touché !${critLabel} Échec automatique d'un jet de sauvegarde contre la mort (${result.failures}/3).${result.dead ? ` 💀 ${target.name} succombe à ses blessures.` : ""}`;
    } else {
      // result.amount : montant réellement appliqué (post-résistance de
      // Rage éventuelle) — distinct de `damage`, qui reste le montant
      // pré-résistance calculé ci-dessus. Toujours afficher amount, jamais
      // damage, sous peine d'un texte incohérent avec les PV restants.
      const resistanceLabel = result.amount < damage ? " (résistance)" : "";
      // Rage implacable (Barbare niveau 11, docs/adr/classes/barbarian.md
      // point 4) — survit à 1 PV au lieu de 0.
      const relentlessRageLabel = result.relentlessRage ? " 🔥 Rage implacable — survit avec 1 PV !" : "";
      mechanicalSummary = `\n\n🎲 ${participant.name} attaque ${target.name} avec ${action.name}${modeLabel} : ${attack.roll}+${action.attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → touché !${critLabel} ${result.amount} dégâts${uncannyDodgeLabel}${deflectMissilesLabel}${resistanceLabel}${protectionLabel} (PV restants : ${target.hp}/${target.hpMax}).${concentrationCheckLabel(result)}${relentlessRageLabel}`;
    }
  } else {
    const fumbleLabel = attack.roll === 1 ? " (échec critique)" : "";
    mechanicalSummary = `\n\n🎲 ${participant.name} attaque ${target.name} avec ${action.name}${modeLabel} : ${attack.roll}+${action.attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → raté${fumbleLabel}${protectionLabel}.`;
  }

  gameState.lastDevTrace = buildDevTrace("monster_turn", userMessage, text);
  return text + auraNarration + mechanicalSummary;
}

// Modificateur de caractéristique de lancement de sorts du joueur, résolu
// depuis sa classe (data/classes.json#spellcasting.spellcastingAbility.index,
// ex. "int"/"wis"/"cha" — compatible avec les clés de player.abilityScores).
function spellcastingAbilityModifier(player) {
  const abilityKey = dnd5eSystem.getClasses()[player.classId]?.spellcasting?.spellcastingAbility?.index;
  const score = (player.abilityScores || {})[abilityKey] ?? 10;
  return dnd5eRules.abilityModifier(score);
}

// --- Effets actifs de combat (phase 16) -------------------------------------
// Voir systems/dnd5e/condition-effects.js pour le mapping mécanique complet.
// Petites fonctions d'agrégation réutilisées par resolvePlayerAttack,
// resolvePlayerSpellSave et resolveMonsterTurn — un participant peut porter
// plusieurs effets actifs simultanément (ex. Béni + Entravé).

function activeEffectsOf(participantId) {
  return gameState.combat.participants.find((p) => p.id === participantId)?.activeEffects || [];
}

function attackRollBonusDiceFor(participantId) {
  return activeEffectsOf(participantId)
    .filter((e) => e.mods?.attackRollBonusDice)
    .map((e) => e.mods.attackRollBonusDice);
}

// Inspiration bardique — extension jets de compétence/sauvegarde (docs/adr/
// classes/bard.md chantier D2) : lit le même mod attackRollBonusDice que
// attackRollBonusDiceFor, mais filtré en plus sur consumedOnNextAttack pour
// isoler spécifiquement l'Inspiration bardique — Béni (Bless, condition-
// effects.js) pose aussi attackRollBonusDice (sans consumedOnNextAttack, lui
// n'expire jamais à l'usage) et NE doit PAS s'appliquer aux jets de
// compétence (RAW : Béni ne couvre que jets d'attaque et de sauvegarde,
// jamais les tests de caractéristique). Consommé explicitement par
// consumeInspirationDice ci-dessous plutôt que par le filtre
// consumedOnNextAttack générique de resolvePlayerAttack, qui ne doit PAS
// retirer cet effet sur un simple jet de compétence/sauvegarde (contrairement
// à une attaque).
function skillCheckBonusDiceFor(participantId) {
  return activeEffectsOf(participantId)
    .filter((e) => e.mods?.attackRollBonusDice && e.mods?.consumedOnNextAttack)
    .map((e) => e.mods.attackRollBonusDice);
}

// Retire spécifiquement l'effet "dé d'Inspiration bardique reçu" (identifié
// par la combinaison attackRollBonusDice + consumedOnNextAttack) après un
// jet de compétence/sauvegarde qui l'a consommé — jamais les autres effets
// consumedOnNextAttack (ex. "caché", Se cacher, qui ne se rompt que sur une
// attaque, pas ici).
function consumeInspirationDice(participantId) {
  const participant = gameState.combat.participants.find((p) => p.id === participantId);
  if (!participant) return;
  participant.activeEffects = (participant.activeEffects || []).filter(
    (e) => !(e.mods?.attackRollBonusDice && e.mods?.consumedOnNextAttack),
  );
}

// Chance du Sombre Mécène (Dark One's Own Luck, Occultiste Fiélon, docs/adr/
// classes/warlock.md 2b) — contrairement à skillCheckBonusDiceFor ci-dessus
// (activeEffect posé par un tiers, ex. Inspiration bardique), cette réaction
// vit directement sur le joueur (reactionsEnabled + resources), pas sur son
// participant de combat. Le charge unique (1) fait naturellement office de
// "1 seul jet" : une fois consommée, plus aucun jet suivant n'en bénéficie
// avant le prochain repos, sans état supplémentaire à tracker.
function darkOnesOwnLuckBonusDiceFor(player) {
  const def = dnd5eReactions.reactionDefinition("dark-ones-own-luck");
  if (!player || !(player.reactionsEnabled || []).includes("dark-ones-own-luck") || !def.requires(player)) return [];
  return ["1d10"];
}

function consumeDarkOnesOwnLuck(player) {
  player.resources.darkOnesOwnLuck.current -= 1;
}

function savingThrowBonusDiceFor(participantId) {
  return activeEffectsOf(participantId)
    .filter((e) => e.mods?.savingThrowBonusDice)
    .map((e) => e.mods.savingThrowBonusDice);
}

function hasDisadvantageOnAttackRolls(participantId) {
  return activeEffectsOf(participantId).some((e) => e.mods?.disadvantageOnAttackRolls);
}

function grantsAdvantageToAttackers(participantId) {
  return activeEffectsOf(participantId).some((e) => e.mods?.advantageForAttackersAgainst);
}

// État Invisible (docs/adr/classes/ranger.md, brique transversale pour Feral
// Senses) — symétrique de hasDisadvantageOnAttackRolls/grantsAdvantageToAttackers
// ci-dessus, mais polarité inversée : c'est la CIBLE qui impose le
// désavantage à qui l'attaque (pas l'attaquant qui subit son propre
// désavantage), et l'avantage sur ses PROPRES attaques est persistant tant
// que l'effet est posé (pas consommé au premier coup comme advantageOnNextAttack).
function hasDisadvantageAttackingTarget(targetId) {
  return activeEffectsOf(targetId).some((e) => e.mods?.disadvantageForAttackersAgainst);
}

function hasPersistentAdvantageOnAttackRolls(participantId) {
  return activeEffectsOf(participantId).some((e) => e.mods?.advantageOnAttackRolls);
}

// Threading avantage/désavantage aux jets de sauvegarde (brique transversale
// — voir docs/adr/classes/bard.md chantier F, sorcerer.md chantier 2 §Heightened
// Spell, monk.md chantier 2 §Défense patiente, barbarian.md §Danger Sense).
// Symétrique de hasDisadvantageOnAttackRolls/grantsAdvantageToAttackers
// ci-dessus, mais pour resolveSavingThrow plutôt que resolveAttackRoll —
// resolveSavingThrow acceptait déjà ces deux paramètres (phase 16), seuls les
// call-sites de ce fichier ne les renseignaient jamais. Aucun effet actif du
// registre (condition-effects.js) ne pose encore ces mods à ce stade — cette
// brique reste un no-op tant qu'un chantier de classe (Countercharm,
// Heightened Spell, Danger Sense, Défense patiente...) ne pousse pas
// effectivement `advantageOnSavingThrows`/`disadvantageOnSavingThrows` sur un
// participant, exactement comme savingThrowBonusDice avant l'effet "bless".
function hasAdvantageOnSavingThrows(participantId) {
  return activeEffectsOf(participantId).some((e) => e.mods?.advantageOnSavingThrows);
}

function hasDisadvantageOnSavingThrows(participantId) {
  return activeEffectsOf(participantId).some((e) => e.mods?.disadvantageOnSavingThrows);
}

// --- Auras du Paladin (Serment Sacré, docs/adr/classes/paladin.md) --------
// Passives et toujours actives tant qu'un Paladin éligible est conscient dans
// le combat — contrairement au panneau "Réactions" (Voleur), rien à cocher.
// Simplification assumée, cohérente avec le reste du projet (Countercharm,
// Résistance de Rage...) : aucune notion de distance/position dans ce moteur,
// s'applique donc à tout allié du combat, pas seulement à 10/30 pieds.

// Un Paladin est-il conscient et capable de projeter ses auras ? (vivant, PV
// de participant > 0, pas en train d'agoniser).
function isAuraActivePaladin(participant) {
  const pl = gameState.players[participant.id];
  return !!pl && pl.alive && participant.hp > 0 && !pl.dying;
}

// Aura de protection (niveau 6) : bonus égal au modificateur de CHA (minimum
// +1) aux jets de sauvegarde de tout le groupe, Paladin inclus (RAW "vous ou
// une créature amie"). Si plusieurs Paladins niveau 6+ sont présents, seul le
// meilleur bonus compte (RAW, les auras multiples ne se cumulent pas).
function auraOfProtectionBonusFor() {
  const paladins = gameState.combat.participants.filter((p) => {
    const pl = gameState.players[p.id];
    return pl?.classId === "paladin" && pl.level >= 6 && isAuraActivePaladin(p);
  });
  if (paladins.length === 0) return 0;
  return Math.max(
    ...paladins.map((p) => Math.max(1, dnd5eRules.abilityModifier(gameState.players[p.id].abilityScores.cha))),
  );
}

// Aura de courage (niveau 10, frightened) / Aura de dévotion (sous-classe
// Dévotion niveau 7, charmed) : immunité à la condition pour tout le groupe.
// Renvoie le participant Paladin qui bloque la condition, ou null.
function auraBlockingCondition(conditionId) {
  if (conditionId === "frightened") {
    return gameState.combat.participants.find((p) => {
      const pl = gameState.players[p.id];
      return pl?.classId === "paladin" && pl.level >= 10 && isAuraActivePaladin(p);
    }) || null;
  }
  if (conditionId === "charmed") {
    return gameState.combat.participants.find((p) => {
      const pl = gameState.players[p.id];
      return pl?.classId === "paladin" && pl.subclass === "devotion" && pl.level >= 7 && isAuraActivePaladin(p);
    }) || null;
  }
  return null;
}

// CA effective d'un participant, en tenant compte des bonus d'effets actifs
// (ex. +2 Bouclier de la foi) — le champ .ac brut reste la valeur de base
// figée au démarrage du combat (startCombat), jamais mutée directement.
function effectiveArmorClass(participant) {
  const bonus = (participant.activeEffects || []).reduce((sum, e) => sum + (e.mods?.acBonus || 0), 0);
  return participant.ac + bonus;
}

// Suffixe court pour la narration mécanique quand un jet a été fait avec
// avantage/désavantage (phase 16).
function rollModeLabel(rollMode) {
  if (rollMode === "advantage") return " (avantage)";
  if (rollMode === "disadvantage") return " (désavantage)";
  return "";
}

// Suffixe de narration pour le jet de sauvegarde de Constitution contre la
// perte de concentration (phase 17), si applyCombatDamage en a déclenché un
// pour ce coup (uniquement quand la cible touchée est un joueur qui concentrait).
function concentrationCheckLabel(result) {
  if (!result?.concentrationCheck) return "";
  const c = result.concentrationCheck;
  const outcome = c.success ? "réussi, concentration maintenue" : "raté, concentration rompue";
  return ` Jet de sauvegarde CON contre la perte de concentration (DD ${c.dc}) : ${c.roll}+${c.modifier}=${c.total} → ${outcome}.`;
}

/**
 * Résout mécaniquement l'attaque d'un joueur contre un monstre en combat,
 * pendant côté joueur de resolveMonsterTurn() : le MJ a déjà désigné la
 * cible via [CIBLE:id_monstre] (voir parseTags), le jet d'attaque et les
 * dégâts sont calculés ici en code, jamais par le MJ IA. Toujours considéré
 * maîtrisé avec son arme (ou ses sorts) — simplification assumée, comme
 * l'ancre de bonus de maîtrise en dur dans rules-engine.js.
 * @param {object} player - gameState.players[id] du joueur dont c'est le tour
 * @param {string} targetId - id du participant monstre désigné par [CIBLE:...]
 * @param {{spell: object, slotLevel: number} | null} castSpell - sort
 * sélectionné pour ce tour (voir askGM) — si son sort a un jet d'attaque
 * (spell.attackType), résout avec les caractéristiques du sort plutôt que
 * l'arme équipée.
 * @param {number | null} smiteSlotLevel - niveau d'emplacement annoncé pour
 * le Châtiment Divin (Paladin, phase 13), ignoré si castSpell est fourni ou
 * si l'attaque rate.
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
// Résout le dé de dégâts d'un sort lancé, cantrip ou sort à emplacement — les
// deux familles scalent sur une clé différente dans data/spells.json : un
// cantrip (spell.level === 0) scale par PALIER DE NIVEAU DE PERSONNAGE
// (damage.damageAtCharacterLevel, clés "1"/"5"/"11"/"17"), un sort à
// emplacement scale par NIVEAU D'EMPLACEMENT dépensé (damage.damageAtSlotLevel).
function damageDiceForCastSpell(castSpell, player) {
  const { spell, slotLevel } = castSpell;
  if (spell.level === 0) {
    const tiers = Object.keys(spell.damage?.damageAtCharacterLevel || {})
      .map(Number)
      .sort((a, b) => a - b);
    if (tiers.length === 0) return null;
    const tier = [...tiers].reverse().find((t) => t <= player.level) ?? tiers[0];
    return spell.damage.damageAtCharacterLevel[String(tier)];
  }
  return (
    spell.damage?.damageAtSlotLevel?.[String(slotLevel)] ||
    spell.damage?.damageAtSlotLevel?.[String(spell.level)] ||
    null
  );
}

// Arts martiaux / Défense sans armure (Moine, docs/adr/classes/monk.md) — les
// deux perdent tout bénéfice avec une armure OU un bouclier équipé (contrairement
// au Barbare, qui garde son bonus avec un bouclier). Pure (pas de gameState).
function hasArmorOrShieldEquipped(player) {
  const equipment = dnd5eData.get("equipment");
  return (player.inventory || []).some((inst) => {
    if (!inst.equipped) return false;
    const item = equipment[inst.itemId];
    return item?.equipmentCategory?.index === "armor";
  });
}

function resolvePlayerAttack(
  player,
  targetId,
  castSpell = null,
  smiteSlotLevel = null,
  stunningStrike = false,
  recklessAttack = false,
  metamagic = null,
  hurlThroughHell = false,
) {
  const target = gameState.combat.participants.find(
    (p) => p.id === targetId && p.kind === "monster" && p.hp > 0,
  );
  if (!target) return ""; // cible déjà vaincue ou invalide — pas d'attaque à résoudre

  let attackBonus;
  let attackerLabel;
  let damageDice;
  let addAbilityModToDamage;
  let abilityMod;
  let isFinesse = false;
  let isRanged = false;
  let isHeavyWeapon = false; // arme à deux mains ou polyvalente (Combat en armes lourdes, phase 20)
  let weapon = null; // hissé au scope fonction (utilisé plus bas par Combat en duel)

  if (castSpell && castSpell.spell.attackType) {
    abilityMod = spellcastingAbilityModifier(player);
    attackBonus = abilityMod + dnd5eRules.proficiencyBonus(player.level);
    attackerLabel = castSpell.spell.name;
    damageDice = damageDiceForCastSpell(castSpell, player);
    addAbilityModToDamage = false; // RAW : les dégâts de sort n'ajoutent pas le modificateur d'aptitude
  } else if (player.wildShapeForm) {
    // Forme sauvage (Druide, docs/adr/classes/druid.md volet 3) : attaque
    // résolue avec les stats de la BÊTE, pas celles du joueur — attackBonus/
    // damageDice de la bête incluent déjà son propre modificateur de
    // caractéristique (littéral dans le dé, ex. "2d4+2"), abilityMod n'est
    // donc jamais réinjecté en plus (addAbilityModToDamage: false).
    const monster = dnd5eData.get("monsters")[player.wildShapeForm.monsterId];
    // firstAttackAction (voir plus haut) résout aussi le cas Multiattack pour
    // les formes courantes (ape, black-bear, brown-bear, giant-badger,
    // giant-eagle, giant-vulture — toutes ont une vraie attaque juste après
    // Multiattack dans le dataset). Le garde-fou ci-dessous ne couvre donc
    // plus que les formes sans AUCUNE action à attackBonus numérique
    // (aucune connue dans le dataset actuel au niveau où Forme sauvage est
    // accessible, mais conservé par prudence plutôt qu'un calcul NaN silencieux).
    const action = firstAttackAction(monster);
    if (!action) {
      return `\n\n⚠️ ${player.name} (${monster?.name || player.wildShapeForm.monsterId}) ne peut pas encore attaquer dans cette forme — aucune attaque exploitable par le moteur.`;
    }
    abilityMod = 0;
    attackBonus = action.attackBonus;
    attackerLabel = action.name;
    // Même correctif que resolveMonsterTurn ci-dessus (monsterActionDamage) :
    // repli "1d1" seulement si vraiment aucun dé n'est trouvable, pas dès que
    // damage[0].damageDice est absent (armes polyvalentes, ex. Épée longue).
    damageDice = monsterActionDamage(action).damageDice || "1d1";
    addAbilityModToDamage = false;
  } else {
    weapon = getEquippedWeapon(player);
    const abilityScores = player.abilityScores || {};
    const strMod = dnd5eRules.abilityModifier(abilityScores.str ?? 10);
    const dexMod = dnd5eRules.abilityModifier(abilityScores.dex ?? 10);
    isFinesse = weapon?.properties?.some((prop) => prop.index === "finesse");
    isRanged = weapon?.weaponRange === "Ranged";
    isHeavyWeapon = weapon?.properties?.some((prop) => prop.index === "two-handed" || prop.index === "versatile");
    abilityMod = isRanged ? dexMod : isFinesse ? Math.max(strMod, dexMod) : strMod;
    // Maîtrise d'arme (classInfo.proficiencies) : le bonus de maîtrise ne
    // s'ajoute que si la classe est effectivement maîtrisée avec cette arme
    // (catégorie large simple/martiale ou arme nommée individuellement, voir
    // rules-engine.js#classWeaponProficiencies) — sinon un Magicien équipant
    // une arme de guerre toucherait à tort comme s'il y était entraîné.
    const classInfo = dnd5eData.get("classes")[player.classId];
    const isProficientWithWeapon = dnd5eRules.hasWeaponProficiency(dnd5eRules.classWeaponProficiencies(classInfo), weapon);
    attackBonus = abilityMod + (isProficientWithWeapon ? dnd5eRules.proficiencyBonus(player.level) : 0);
    // Archerie (style de combat, talent, phase 20) : +2 au jet d'attaque à distance.
    if (isRanged && (player.feats || []).includes("archery")) attackBonus += 2;
    attackerLabel = weapon?.name || "coup à mains nues";
    damageDice = weapon?.damage?.damageDice || "1d1"; // repli mains nues : 1 dégât + modificateur
    addAbilityModToDamage = true;

    // Arts martiaux (Moine, docs/adr/classes/monk.md point 1) — mains nues ou
    // arme de moine (simple non-lourde/à deux mains non-Ranged, ou fauchon
    // court explicitement listé RAW), sans armure ni bouclier. Bénéfice 1 :
    // DEX utilisable même sans propriété Finesse (écrase le choix isFinesse
    // ci-dessus). Bénéfice 2 : substitue le dé de dégâts par le dé Arts
    // martiaux SEULEMENT s'il est supérieur à celui de l'arme (jamais un
    // remplacement systématique — une arme de moine peut déjà avoir un dé
    // plus gros à haut niveau de dé d'arme fixe, cas RAW rare mais réel).
    const isMonkWeapon =
      !weapon ||
      (weapon.weaponCategory === "Simple" &&
        weapon.weaponRange !== "Ranged" &&
        !weapon.properties?.some((prop) => ["two-handed", "heavy"].includes(prop.index))) ||
      weapon.index === "shortsword";
    const hasMartialArts = player.classId === "monk" && isMonkWeapon && !hasArmorOrShieldEquipped(player);
    if (hasMartialArts) {
      // isMonkWeapon exclut déjà toute arme Ranged (sauf mains nues/fauchon
      // court, jamais à distance) — pas de bonus Archerie à recalculer ici.
      // Toujours maîtrisé ici (pas de re-vérification isProficientWithWeapon) :
      // isMonkWeapon ⊆ maîtrises du Moine (armes simples + fauchon court).
      abilityMod = Math.max(strMod, dexMod);
      attackBonus = abilityMod + dnd5eRules.proficiencyBonus(player.level);
      const { diceCount, diceValue } = dnd5eSystem.resources.levelEntry("monk", player.level).classSpecific.martialArts;
      const weaponDieFacesMatch = /^\d+d(\d+)/.exec(damageDice || "");
      const weaponDieFaces = weaponDieFacesMatch ? parseInt(weaponDieFacesMatch[1], 10) : 0;
      if (diceValue > weaponDieFaces) damageDice = `${diceCount}d${diceValue}`;
    }
  }

  // Effets actifs (phase 16) : dés bonus/désavantage propres à l'attaquant,
  // avantage accordé si la cible est ex. paralysée/entravée ou si l'attaquant
  // bénéficie d'un effet consommé à cette attaque (Se cacher...), CA effective
  // de la cible (ex. +2 Bouclier de la foi). Lu AVANT le filtre
  // consumedOnNextAttack ci-dessous (phase 24) : attackRollBonusDiceFor lit le
  // même tableau activeEffects que celui muté par le filtre — un effet
  // combinant attackRollBonusDice + consumedOnNextAttack (Inspiration
  // bardique) verrait sinon son dé retiré avant d'être compté.
  const attackerParticipant = gameState.combat.participants.find((p) => p.id === player.id);
  const bonusDice = attackRollBonusDiceFor(player.id);
  // État Invisible (docs/adr/classes/ranger.md) : désavantage à attaquer une
  // cible invisible — sauf Feral Senses (Rôdeur niveau 18), qui annule
  // spécifiquement CETTE source de désavantage ("votre incapacité à voir la
  // cible n'impose plus le désavantage"), pas les autres (ex. si le Rôdeur
  // est par ailleurs effrayé, ce désavantage-là reste, voir
  // hasDisadvantageOnAttackRolls ci-dessus, non concerné par l'exception).
  const feralSenses = player.classId === "ranger" && player.level >= 18;
  const disadvantage =
    hasDisadvantageOnAttackRolls(player.id) || (hasDisadvantageAttackingTarget(target.id) && !feralSenses);
  // advantageOnNextAttack (Se cacher) est un mod dédié, distinct de
  // consumedOnNextAttack (phase 24) : un effet consommé à cette attaque
  // n'accorde pas forcément l'avantage (ex. Inspiration bardique, qui ne
  // donne RAW qu'un dé bonus, jamais l'avantage). hasPersistentAdvantageOnAttackRolls
  // (Invisible) est distinct aussi : reste actif tant que l'effet est posé,
  // jamais consommé par une seule attaque.
  const advantageOnNextAttack = attackerParticipant?.activeEffects?.some((e) => e.mods?.advantageOnNextAttack);
  // Attaque téméraire (Barbare, docs/adr/classes/barbarian.md point 2) —
  // avantage sur les attaques de MÊLÉE à la Force. Simplification assumée :
  // toute attaque de mêlée à l'arme compte (pas de distinction sur une arme
  // à finesse effectivement résolue via DEX plutôt que FOR — cas RAW marginal,
  // un Barbare équipant rarement une arme à finesse).
  const isMeleeStrengthAttack = !castSpell && !isRanged;
  const advantage =
    grantsAdvantageToAttackers(target.id) ||
    !!advantageOnNextAttack ||
    hasPersistentAdvantageOnAttackRolls(player.id) ||
    (recklessAttack && isMeleeStrengthAttack);
  const targetAC = effectiveArmorClass(target);

  // Foe Slayer (Rôdeur niveau 20, docs/adr/classes/ranger.md) — ajoute le
  // modificateur de Sagesse au jet d'ATTAQUE (choix serveur simplifié :
  // toujours l'attaque plutôt que les dégâts, RAW laisse le choix après avoir
  // vu le résultat, ce que cette architecture requête/réponse ne permet pas
  // facilement — écart documenté), 1×/tour, contre un ennemi juré uniquement.
  let foeSlayerLabel = "";
  if (
    player.classId === "ranger" &&
    player.level >= 20 &&
    !gameState.combat.foeSlayerUsedThisTurn &&
    (player.favoredEnemies || []).includes(dnd5eData.get("monsters")[target.monsterId]?.type)
  ) {
    const wisMod = dnd5eRules.abilityModifier(player.abilityScores?.wis ?? 10);
    attackBonus += wisMod;
    gameState.combat.foeSlayerUsedThisTurn = true;
    foeSlayerLabel = ` (+${wisMod} Foe Slayer)`;
  }

  // Se cacher (Action rusée, Voleur, phase 21) et autres effets à
  // consommation immédiate (Inspiration bardique, phase 24) : retirés dès
  // cette attaque, qu'elle touche ou rate — RAW, attaquer révèle toujours un
  // Voleur caché, et l'Inspiration bardique se consomme sur la tentative.
  if (attackerParticipant?.activeEffects?.some((e) => e.mods?.consumedOnNextAttack)) {
    attackerParticipant.activeEffects = attackerParticipant.activeEffects.filter((e) => !e.mods?.consumedOnNextAttack);
  }

  // Critique amélioré/supérieur (Guerrier — sous-classe Champion, docs/adr/
  // classes/fighter.md, styles de combat) — RAW limité aux attaques à l'arme
  // (!castSpell), première mécanique de sous-classe câblée (SUBCLASS_MECHANICS,
  // phase 26, passe de {} à une entrée réelle).
  const criticalThreshold =
    !castSpell && player.classId === "fighter" && player.subclass === "champion"
      ? player.level >= 15
        ? 18
        : player.level >= 3
          ? 19
          : 20
      : 20;
  const attack = dnd5eRules.resolveAttackRoll({ attackBonus, targetAC, bonusDice, advantage, disadvantage, criticalThreshold });
  traceCombat({
    type: "attack_roll",
    attacker: player.name,
    attackerLabel,
    spellId: castSpell?.spell.index ?? null,
    weaponId: weapon?.index ?? null,
    target: target.name,
    attackBonus,
    advantage,
    disadvantage,
    bonusDice,
    roll: attack.roll,
    rollMode: attack.rollMode,
    bonusRoll: attack.bonusRoll,
    total: attack.total,
    targetAC,
    hit: attack.hit,
    critical: attack.critical,
  });
  const modeLabel = rollModeLabel(attack.rollMode);
  const bonusLabel = attack.bonusRoll ? `+${attack.bonusRoll}` : "";

  // Coup de chance (Stroke of Luck, Voleur niveau 20, docs/adr/classes/
  // rogue.md) — réaction cochée à l'avance (POST /reactions), transforme un
  // jet d'attaque raté en réussite (jamais un critique — RAW "turn the miss
  // into a hit", pas "into a critical hit"). Décompte AVANT le early-return
  // sur échec, pour que la charge soit bien consommée même si le coup ainsi
  // transformé est ensuite décrit comme touché.
  let strokeOfLuckLabel = "";
  if (!attack.hit) {
    const strokeOfLuck = dnd5eReactions.reactionDefinition("stroke-of-luck");
    if ((player.reactionsEnabled || []).includes("stroke-of-luck") && strokeOfLuck.requires(player)) {
      player.resources.strokeOfLuck.current -= 1;
      attack.hit = true;
      strokeOfLuckLabel = " (Coup de chance — échec transformé en réussite)";
    }
  }

  if (!attack.hit) {
    const fumbleLabel = attack.roll === 1 ? " (échec critique)" : "";
    return `\n\n🎲 ${player.name} attaque ${target.name} avec ${attackerLabel}${modeLabel} : ${attack.roll}+${attackBonus}${bonusLabel}=${attack.total}${foeSlayerLabel} vs CA ${targetAC} → raté${fumbleLabel}.`;
  }
  const critLabel = attack.critical ? " 💥 Coup critique !" : "";

  // Combat en armes lourdes (style de combat, talent, phase 20) : relance UNE
  // fois chaque dé de dégâts sous 3 (1 ou 2), garde le second jet même s'il
  // est pire — uniquement à l'arme (jamais un sort), arme à deux mains ou
  // polyvalente équipée.
  const hasGreatWeaponFighting = !castSpell && isHeavyWeapon && (player.feats || []).includes("great-weapon-fighting");
  // Critique brutal (Barbare, docs/adr/classes/barbarian.md point 3) — RAW
  // limité aux attaques de MÊLÉE à l'arme (jamais un sort, jamais à distance) ;
  // n'a rien à voir avec la Rage (s'applique sur tout critique en mêlée, rage
  // active ou non). classSpecific.brutalCriticalDice : 0 avant niveau 9.
  const extraCriticalDice =
    !castSpell && !isRanged && player.classId === "barbarian"
      ? dnd5eSystem.resources.levelEntry("barbarian", player.level).classSpecific.brutalCriticalDice
      : 0;
  // Sort amplifié (Empowered Spell, Ensorceleur, docs/adr/classes/sorcerer.md
  // chantier 2) — relance jusqu'à (mod CHA, min 1) dés de dégâts, garde le
  // nouveau résultat même pire (RAW). Uniquement sur un sort (Métamagie), et
  // seulement si le lanceur a effectivement le mod CHA en jeu — toujours vrai
  // pour un Ensorceleur, la validation de connaissance/coût vit côté server.js.
  const empoweredRerollCount =
    castSpell && metamagic?.id === "empowered-spell" ? Math.max(1, dnd5eRules.abilityModifier(player.abilityScores?.cha ?? 10)) : 0;
  const rollWeaponDamage = () =>
    dnd5eRules.rollDice(damageDice, {
      critical: attack.critical,
      rerollBelow: hasGreatWeaponFighting ? 3 : 0,
      extraCriticalDice,
      rerollCount: empoweredRerollCount,
    });

  let rolled = damageDice ? rollWeaponDamage() : 0;

  // Combat robuste / Savage Attacker (talent, phase 20) : relance l'intégralité
  // des dés de dégâts une fois par tour, garde le meilleur des deux totaux —
  // avant ajout du modificateur d'aptitude (RAW), uniquement à l'arme.
  let savageAttackerUsed = false;
  if (!castSpell && damageDice && (player.feats || []).includes("savage-attacker") && !gameState.combat.savageAttackerUsedThisTour) {
    rolled = Math.max(rolled, rollWeaponDamage());
    gameState.combat.savageAttackerUsedThisTour = true;
    savageAttackerUsed = true;
  }

  // Attaque sournoise (Voleur, phase 12) : bonus conditionnel une fois par
  // tour sur une attaque à l'arme (jamais un sort), arme de finesse ou à
  // distance équipée — option B actée (pas de vérification d'avantage/allié
  // adjacent, notions absentes du moteur actuel).
  let sneakAttackDice = null;
  let sneakAttackDamage = 0;
  if (!castSpell && player.classId === "rogue" && (isFinesse || isRanged) && !gameState.combat.sneakAttackUsedThisTurn) {
    const { diceCount, diceValue } = dnd5eSystem.resources.levelEntry("rogue", player.level).classSpecific.sneakAttack;
    sneakAttackDice = `${diceCount}d${diceValue}`;
    sneakAttackDamage = dnd5eRules.rollDice(sneakAttackDice, { critical: attack.critical });
    gameState.combat.sneakAttackUsedThisTurn = true;
  }

  // Châtiment Divin (Paladin, phase 13) : dépense volontaire d'un emplacement
  // de sort, décomptée seulement maintenant que le coup est confirmé touché —
  // annoncer smiteSlotLevel sur une attaque ratée ne consomme jamais
  // l'emplacement. Jamais sur un sort (déjà rejeté en amont dans server.js,
  // le `!castSpell` ici est une sécurité redondante).
  let smiteDice = null;
  let smiteDamage = 0;
  if (!castSpell && smiteSlotLevel) {
    const smiteSlot = player.resources?.[`spellSlot${smiteSlotLevel}`];
    if (smiteSlot && smiteSlot.current > 0) {
      smiteSlot.current -= 1;
      const monster = dnd5eData.get("monsters")[target.monsterId];
      let diceCount = Math.min(5, 1 + smiteSlotLevel);
      if (monster?.type === "undead" || monster?.type === "fiend") diceCount += 1;
      smiteDice = `${diceCount}d8`;
      smiteDamage = dnd5eRules.rollDice(smiteDice, { critical: attack.critical });
    }
  }

  // Châtiment Divin amélioré (Improved Divine Smite, Paladin niveau 11,
  // docs/adr/classes/paladin.md) — +1d8 radiant SYSTÉMATIQUE sur toute
  // attaque de MÊLÉE réussie (aucune ressource dépensée), se cumule avec un
  // Châtiment Divin actif déclaré le même coup (smiteDamage ci-dessus).
  let improvedSmiteDamage = 0;
  if (!castSpell && !isRanged && player.classId === "paladin" && player.level >= 11) {
    improvedSmiteDamage = dnd5eRules.rollDice("1d8", { critical: attack.critical });
  }

  // Précipité en Enfer (Hurl Through Hell, Occultiste Fiélon niveau 14,
  // docs/adr/classes/warlock.md 2d) — décomptée sur un coup confirmé touché,
  // indépendamment du type de cible (RAW : la charge est dépensée même
  // contre un fiélon, qui n'en subit alors aucun dégât supplémentaire). Volet
  // narratif "bannie 1 round" non modélisé (pas de retrait temporaire du
  // combat dans ce moteur) — traité comme un gros bonus de dégâts ponctuel,
  // documenté comme simplification assumée.
  let hurlThroughHellDamage = 0;
  let hurlThroughHellLabel = "";
  if (!castSpell && hurlThroughHell && player.resources?.hurlThroughHell?.current > 0) {
    player.resources.hurlThroughHell.current -= 1;
    const monster = dnd5eData.get("monsters")[target.monsterId];
    if (monster?.type !== "fiend") {
      hurlThroughHellDamage = dnd5eRules.rollDice("10d10", { critical: attack.critical });
      hurlThroughHellLabel = ` (dont ${hurlThroughHellDamage} précipité en enfer, 10d10)`;
    } else {
      hurlThroughHellLabel = " (Précipité en Enfer — sans effet contre un fiélon)";
    }
  }

  // Rafale occulte amplifiée (Agonizing Blast, Occultiste, phase 19) : ajoute
  // le modificateur de Charisme aux dégâts d'Eldritch Blast — exception
  // nommée (RAW, les dégâts de sort n'ajoutent normalement pas le
  // modificateur d'aptitude), pas une règle générale à étendre à d'autres
  // sorts/invocations.
  let agonizingBlastBonus = 0;
  if (castSpell?.spell.index === "eldritch-blast" && (player.invocations || []).includes("agonizing-blast")) {
    agonizingBlastBonus = dnd5eRules.abilityModifier(player.abilityScores?.cha ?? 10);
  }

  // Rage (Barbare, phase 24) : bonus de dégâts fixe (pas un dé), posé par
  // resolveRageBonusAction dans l'effet actif "raging". Simplification
  // assumée : appliqué à toute attaque de mêlée à l'arme, sans distinguer
  // quelle aptitude (Force/Dextérité) a servi pour une arme de finesse — le
  // moteur n'expose pas cette distinction (abilityMod prend déjà le meilleur
  // des deux), même niveau de granularité que l'Attaque sournoise "option B".
  // Résistance aux dégâts B/P/S encaissés (volet défensif de Rage) :
  // volontairement différée, voir docs/adr/systemes_jeu_multiples/24-phase-24-rage-frappe-etourdissante-inspiration-bardique.md.
  let rageDamage = 0;
  if (!castSpell && !isRanged) {
    const ragingEffect = attackerParticipant?.activeEffects?.find((e) => e.id === "raging");
    if (ragingEffect) rageDamage = ragingEffect.mods.damageBonus;
  }

  // Combat en duel (style de combat, docs/adr/classes/fighter.md chantier 5)
  // : +2 dégâts fixes en maniant une arme de mêlée à une main SANS autre arme
  // équipée (RAW exclut explicitement le combat à deux armes/bouclier ne
  // compte pas comme une "autre arme" ici — seul le compte d'objets de
  // catégorie "weapon" équipés importe, un bouclier a sa propre catégorie).
  let duelingBonus = 0;
  if (!castSpell && weapon && !isRanged && !isHeavyWeapon && (player.feats || []).includes("dueling")) {
    const equipmentCatalog = dnd5eData.get("equipment");
    const equippedWeaponCount = (player.inventory || []).filter(
      (inst) => inst.equipped && equipmentCatalog[inst.itemId]?.equipmentCategory?.index === "weapon",
    ).length;
    if (equippedWeaponCount === 1) duelingBonus = 2;
  }

  const damage = Math.max(
    1,
    rolled +
      (addAbilityModToDamage ? abilityMod : 0) +
      sneakAttackDamage +
      smiteDamage +
      improvedSmiteDamage +
      hurlThroughHellDamage +
      agonizingBlastBonus +
      rageDamage +
      duelingBonus,
  );
  applyCombatDamage(target.id, damage);
  traceCombat({
    type: "damage",
    attacker: player.name,
    target: target.name,
    damage,
    damageType: null,
    breakdown: { rolled, sneakAttackDamage, smiteDamage, improvedSmiteDamage, hurlThroughHellDamage, agonizingBlastBonus, rageDamage, duelingBonus },
    hpAfter: target.hp,
    hpMax: target.hpMax,
    defeated: target.hp <= 0,
  });
  // Bénédiction du Sombre Mécène (Occultiste Fiélon, docs/adr/classes/
  // warlock.md 2a) — PV temporaires en achevant une créature. RAW : ne
  // s'additionne jamais à un total existant, remplace par le plus élevé des
  // deux (voir game-state.js#applyCombatDamage pour l'absorption).
  if (target.hp <= 0 && player.classId === "warlock" && player.subclass === "fiend") {
    const bonus = Math.max(1, dnd5eRules.abilityModifier(player.abilityScores?.cha ?? 10) + player.level);
    player.tempHp = Math.max(player.tempHp || 0, bonus);
  }
  const defeated = target.hp <= 0 ? " 💀 vaincu !" : "";
  const sneakLabel = sneakAttackDice ? ` (dont ${sneakAttackDamage} sournois, ${sneakAttackDice})` : "";
  const smiteLabel = smiteDice ? ` (dont ${smiteDamage} châtiment divin, ${smiteDice})` : "";
  const improvedSmiteLabel = improvedSmiteDamage ? ` (dont ${improvedSmiteDamage} châtiment divin amélioré, 1d8)` : "";
  const agonizingLabel = agonizingBlastBonus ? ` (dont ${agonizingBlastBonus} rafale occulte amplifiée)` : "";
  const savageLabel = savageAttackerUsed ? " (dégâts relancés — Combat robuste)" : "";
  const rageLabel = rageDamage ? ` (dont ${rageDamage} rage)` : "";
  const duelingLabel = duelingBonus ? ` (dont ${duelingBonus} combat en duel)` : "";
  const empoweredLabel = empoweredRerollCount > 0 ? ` (Sort amplifié — ${empoweredRerollCount} dé(s) relancé(s))` : "";

  // Frappe étourdissante (Moine, phase 24) : consomme 1 point de Ki sur un
  // coup confirmé touché, indépendamment du résultat du jet de sauvegarde
  // (RAW — la tentative coûte le point, réussie ou non). roundsRemaining: 2,
  // pas 1 : "jusqu'à la fin du PROCHAIN tour du monstre" compte tenu du point
  // de décompte (décrémenté au début du propre tour du monstre, voir
  // decrementActiveEffects) — ne pas "corriger" vers 1 sans relire ce
  // commentaire, ce n'est pas une erreur de calcul.
  let stunLabel = "";
  if (!castSpell && stunningStrike) {
    const kiPool = player.resources?.ki;
    if (kiPool && kiPool.current > 0) {
      kiPool.current -= 1;
      const monster = dnd5eData.get("monsters")[target.monsterId];
      const dc = 8 + dnd5eRules.proficiencyBonus(player.level) + dnd5eRules.abilityModifier(player.abilityScores?.wis ?? 10);
      const savingThrowProf = monster?.proficiencies?.find((p) => p.proficiency?.index === "saving-throw-con");
      const modifier = savingThrowProf ? savingThrowProf.value : dnd5eRules.abilityModifier(monster?.constitution ?? 10);
      const disadvantage = hasDisadvantageOnSavingThrows(target.id);
      const advantage = hasAdvantageOnSavingThrows(target.id);
      const save = dnd5eRules.resolveSavingThrow({ modifier, dc, advantage, disadvantage });
      if (!save.success) {
        target.activeEffects = target.activeEffects || [];
        target.activeEffects.push({
          id: "stunned",
          label: "Étourdi",
          source: player.id,
          roundsRemaining: 2,
          mods: { preventsAction: true, advantageForAttackersAgainst: true },
        });
      }
      stunLabel = ` — Frappe étourdissante : jet de sauvegarde CON (DD ${dc})${rollModeLabel(save.rollMode)} : ${save.roll}+${modifier}=${save.total} → ${save.success ? "réussi" : "raté, étourdi !"}`;
    }
  }

  return `\n\n🎲 ${player.name} attaque ${target.name} avec ${attackerLabel}${modeLabel} : ${attack.roll}+${attackBonus}${bonusLabel}=${attack.total}${foeSlayerLabel} vs CA ${targetAC} → touché !${strokeOfLuckLabel}${critLabel} ${damage} dégâts${sneakLabel}${smiteLabel}${improvedSmiteLabel}${hurlThroughHellLabel}${agonizingLabel}${savageLabel}${rageLabel}${duelingLabel}${empoweredLabel} (PV restants : ${target.hp}/${target.hpMax}).${defeated}${stunLabel}`;
}

/**
 * Résout mécaniquement un sort à jet de sauvegarde lancé par un joueur en
 * combat, potentiellement contre plusieurs cibles (zone d'effet) désignées
 * par le MJ via [CIBLES:...] (voir parseTags). Chaque cible fait son propre
 * jet de sauvegarde contre la DD du lanceur ; dégâts pleins en cas d'échec,
 * selon spell.dc.dcSuccess en cas de réussite ("half" = moitié arrondie au
 * plus bas, "none"/"other" = aucun dégât mécanique, effet narratif seulement).
 * Un jet de sauvegarde ne "critique" jamais pour les dégâts (RAW), seuls les
 * jets d'attaque doublent les dégâts — voir resolvePlayerAttack.
 * @param {object} player - gameState.players[id] du joueur dont c'est le tour
 * @param {string[]} targetIds - ids des participants monstres désignés par [CIBLES:...]
 * @param {{spell: object, slotLevel: number} | null} castSpell - sort sélectionné pour ce tour
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolvePlayerSpellSave(player, targetIds, castSpell, metamagic = null) {
  if (!castSpell || !castSpell.spell.dc) return ""; // pas de sort à sauvegarde valide en contexte — rien à résoudre

  const { spell } = castSpell;
  const dc = 8 + dnd5eRules.proficiencyBonus(player.level) + spellcastingAbilityModifier(player);
  const dcAbility = spell.dc.dcType?.index; // ex. "dex"
  // Sort amplifié (Empowered Spell, Ensorceleur, docs/adr/classes/sorcerer.md
  // chantier 2) — même principe que resolvePlayerAttack ci-dessus.
  const empoweredRerollCount =
    metamagic?.id === "empowered-spell" ? Math.max(1, dnd5eRules.abilityModifier(player.abilityScores?.cha ?? 10)) : 0;
  const empoweredLabel = empoweredRerollCount > 0 ? ` (Sort amplifié — ${empoweredRerollCount} dé(s) relancé(s))` : "";
  const dcSuccess = spell.dc.dcSuccess; // "half" | "none" | "other"
  const damageDice = damageDiceForCastSpell(castSpell, player);
  const abilityFullName = { str: "strength", dex: "dexterity", con: "constitution", int: "intelligence", wis: "wisdom", cha: "charisma" }[dcAbility];

  const lines = [];
  for (const targetId of targetIds) {
    const target = gameState.combat.participants.find((p) => p.id === targetId && p.kind === "monster" && p.hp > 0);
    if (!target) continue; // cible déjà vaincue ou invalide

    const monster = dnd5eData.get("monsters")[target.monsterId];
    const savingThrowProf = monster?.proficiencies?.find((p) => p.proficiency?.index === `saving-throw-${dcAbility}`);
    const modifier = savingThrowProf ? savingThrowProf.value : dnd5eRules.abilityModifier(monster?.[abilityFullName] ?? 10);

    // Effets actifs (phase 16) : dés bonus au jet de sauvegarde propres à la
    // cible (ex. +1d4 Béni) + avantage/désavantage (chantier transversal, voir
    // hasAdvantageOnSavingThrows/hasDisadvantageOnSavingThrows ci-dessus).
    const bonusDice = savingThrowBonusDiceFor(target.id);
    // Sort intensifié (Heightened Spell, Ensorceleur, docs/adr/classes/
    // sorcerer.md chantier 2) — désavantage forcé sur CE jet de sauvegarde
    // (RAW : "one creature", simplification assumée : tous les ciblés d'un
    // sort à zone, pas une désignation séparée — cohérent avec le reste des
    // simplifications déjà actées dans ce projet).
    const disadvantage = hasDisadvantageOnSavingThrows(target.id) || metamagic?.id === "heightened-spell";
    const advantage = hasAdvantageOnSavingThrows(target.id);
    const save = dnd5eRules.resolveSavingThrow({ modifier, dc, bonusDice, advantage, disadvantage });
    const bonusLabel = save.bonusRoll ? `+${save.bonusRoll}` : "";
    const fullDamage = damageDice ? dnd5eRules.rollDice(damageDice, { rerollCount: empoweredRerollCount }) : 0;
    const damage = save.success ? (dcSuccess === "half" ? Math.floor(fullDamage / 2) : 0) : fullDamage;

    if (damage > 0) applyCombatDamage(target.id, damage);
    traceCombat({
      type: "saving_throw",
      spellId: spell.index,
      caster: player.name,
      target: target.name,
      dc,
      ability: dcAbility,
      modifier,
      advantage,
      disadvantage,
      roll: save.roll,
      rollMode: save.rollMode,
      bonusRoll: save.bonusRoll,
      total: save.total,
      success: save.success,
      fullDamage,
      damage,
      hpAfter: target.hp,
      hpMax: target.hpMax,
      defeated: target.hp <= 0,
    });
    // Bénédiction du Sombre Mécène (Occultiste Fiélon, docs/adr/classes/
    // warlock.md 2a) — même déclenchement que resolvePlayerAttack ci-dessus,
    // pour un sort à jet de sauvegarde qui achève la cible.
    if (target.hp <= 0 && player.classId === "warlock" && player.subclass === "fiend") {
      const bonus = Math.max(1, dnd5eRules.abilityModifier(player.abilityScores?.cha ?? 10) + player.level);
      player.tempHp = Math.max(player.tempHp || 0, bonus);
    }
    const defeated = target.hp <= 0 ? " 💀 vaincu !" : "";
    const outcome = save.success ? "réussi" : "raté";
    lines.push(
      `🎲 ${target.name} — jet de sauvegarde ${(dcAbility || "?").toUpperCase()} contre ${spell.name} (DD ${dc})${rollModeLabel(save.rollMode)} : ${save.roll}+${modifier}${bonusLabel}=${save.total} → ${outcome} ! ${damage} dégâts${empoweredLabel} (PV restants : ${target.hp}/${target.hpMax}).${defeated}`,
    );
  }

  if (lines.length === 0) return "";
  return `\n\n${lines.join("\n")}`;
}

/**
 * Résout un effet de zone à jet de sauvegarde d'un monstre/piège contre des
 * joueurs (phase 22, complète l'Esquive totale du Voleur) — symétrique de
 * resolvePlayerSpellSave mais dans l'autre sens (monstre → joueurs). Chaque
 * joueur désigné par [ZONE:...] (voir parseTags) fait son propre jet de
 * sauvegarde contre dc : dégâts pleins en cas d'échec, moitié arrondie au
 * plus bas en cas de réussite — sauf pour un Voleur niveau 7+ (Esquive
 * totale), qui prend le résultat inverse (aucun dégât si réussite, moitié
 * seulement si échec).
 * @param {object} monsterParticipant - participant de combat à l'origine de l'effet
 * @param {string[]} targetIds - ids des joueurs désignés par [ZONE:...]
 * @param {{dc: number, ability: string, damageDice: string, damageType?: string|null}} params
 * - damageType (docs/adr/classes/barbarian.md point 1b) : optionnel, `null`
 * si le MJ ne l'a pas précisé (ancien format de balise ou champ non reconnu)
 * — aucune résistance de type appliquée dans ce cas, comportement identique
 * à avant ce chantier.
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveMonsterAreaSave(monsterParticipant, targetIds, { dc, ability, damageDice, damageType = null }) {
  const lines = [];
  for (const targetId of targetIds) {
    const participant = gameState.combat.participants.find((p) => p.id === targetId && p.kind === "player");
    const player = gameState.players[targetId];
    if (!participant || !player || !player.alive) continue; // cible invalide ou morte

    const abilityScore = player.abilityScores?.[ability] ?? 10;
    const abilityMod = dnd5eRules.abilityModifier(abilityScore);
    const classInfo = dnd5eData.get("classes")[player.classId];
    // Slippery Mind (Voleur niveau 15, docs/adr/classes/rogue.md) — maîtrise
    // "bonus" accordée par une feature de niveau plutôt que par la classe
    // elle-même, consultée en plus de la liste figée classInfo.savingThrows.
    const isProficient =
      classInfo?.savingThrows?.some((s) => s.index === ability) || (player.bonusSavingThrowProficiencies || []).includes(ability);
    // Aura de protection (Paladin, docs/adr/classes/paladin.md) — bonus égal
    // au modificateur de CHA (min +1) d'un Paladin niveau 6+ conscient dans
    // le combat, s'applique aussi à lui-même.
    const modifier =
      abilityMod + (isProficient ? dnd5eRules.proficiencyBonus(player.level) : 0) + auraOfProtectionBonusFor();
    // Inspiration bardique (docs/adr/classes/bard.md chantier D2) — dé bonus
    // s'il en reste un non consommé sur ce joueur, retiré après usage.
    const inspirationDice = skillCheckBonusDiceFor(participant.id);
    // Chance du Sombre Mécène (Occultiste Fiélon, docs/adr/classes/warlock.md
    // 2b) — même principe qu'Inspiration bardique ci-dessus, mais vit sur le
    // joueur (reactionsEnabled + resources), pas sur son participant.
    const luckDice = darkOnesOwnLuckBonusDiceFor(player);
    const persistentBonusDice = savingThrowBonusDiceFor(participant.id);
    const disadvantage = hasDisadvantageOnSavingThrows(participant.id);
    const advantage = hasAdvantageOnSavingThrows(participant.id);

    let save = dnd5eRules.resolveSavingThrow({ modifier, dc, bonusDice: [...persistentBonusDice, ...inspirationDice, ...luckDice], advantage, disadvantage });
    if (inspirationDice.length > 0) consumeInspirationDice(participant.id);
    if (luckDice.length > 0) consumeDarkOnesOwnLuck(player);
    const luckLabel = luckDice.length > 0 ? " (Chance du Sombre Mécène)" : "";

    // Indomptable (Guerrier, docs/adr/classes/fighter.md chantier 3) —
    // réaction cochée à l'avance (POST /reactions), même principe qu'Esquive
    // expéditive (Voleur) : relance FORCÉE (le nouveau résultat s'impose,
    // même pire, RAW) sur un jet de sauvegarde raté. Pas de garde "1×/round"
    // comme Esquive expéditive — seule la charge (0-3 selon niveau) limite
    // l'usage. L'Inspiration bardique n'est PAS réappliquée sur la relance
    // (ressource à usage unique déjà consommée ci-dessus, une seule fois) ;
    // les dés persistants (ex. Béni) le sont, une Bénédiction s'appliquant
    // RAW à chaque jet de sauvegarde tant qu'elle dure.
    let indomitableLabel = "";
    if (!save.success) {
      const indomitable = dnd5eReactions.reactionDefinition("indomitable");
      if ((player.reactionsEnabled || []).includes("indomitable") && indomitable.requires(player)) {
        player.resources.indomitable.current -= 1;
        save = dnd5eRules.resolveSavingThrow({ modifier, dc, bonusDice: persistentBonusDice, advantage, disadvantage });
        indomitableLabel = " (Indomptable — relance)";
      }
    }
    const bonusLabel = save.bonusRoll ? `+${save.bonusRoll}` : "";
    const fullDamage = damageDice ? dnd5eRules.rollDice(damageDice) : 0;

    // Esquive totale (Voleur niveau 7+, phase 22) : grille de résultat
    // inversée par rapport au comportement par défaut — deux branches
    // explicites plutôt qu'un multiplicateur générique, pour rester lisible.
    // Évasion (docs/adr/classes/monk.md chantier 6) : extension triviale de
    // l'Esquive totale déjà câblée pour le Voleur — même seuil de niveau,
    // même comportement, RAW identique pour les deux classes.
    const hasEvasion = (player.classId === "rogue" || player.classId === "monk") && player.level >= 7;
    const damage = hasEvasion
      ? save.success
        ? 0
        : Math.floor(fullDamage / 2)
      : save.success
        ? Math.floor(fullDamage / 2)
        : fullDamage;

    const result = damage > 0 ? applyCombatDamage(targetId, damage, { damageType }) : null;
    traceCombat({
      type: "saving_throw",
      source: monsterParticipant.name,
      target: player.name,
      dc,
      ability,
      modifier,
      advantage,
      disadvantage,
      roll: save.roll,
      rollMode: save.rollMode,
      bonusRoll: save.bonusRoll,
      total: save.total,
      success: save.success,
      fullDamage,
      damage,
      damageType,
      amount: result?.amount ?? damage,
      hpAfter: gameState.players[targetId]?.hp,
      defeated: !!result?.dead,
    });
    const outcome = save.success ? "réussi" : "raté";
    const evasionLabel = hasEvasion ? " (Esquive totale)" : "";
    const abilityLabel = ability.toUpperCase();

    if (result?.downedHit) {
      lines.push(
        `🎲 ${player.name}, déjà inconscient — jet de sauvegarde ${abilityLabel} contre ${monsterParticipant.name} (DD ${dc})${rollModeLabel(save.rollMode)} : ${save.roll}+${modifier}${bonusLabel}=${save.total} → ${outcome} !${indomitableLabel}${luckLabel}${evasionLabel} Échec automatique d'un jet de sauvegarde contre la mort (${result.failures}/3).${result.dead ? ` 💀 ${player.name} succombe à ses blessures.` : ""}`,
      );
      continue;
    }

    // result.amount : montant réellement appliqué (post-résistance de Rage
    // éventuelle) — result est `null` quand damage valait déjà 0 (Esquive
    // totale réussie), auquel cas `damage` (0) reste la valeur correcte.
    const appliedAmount = result ? result.amount : damage;
    const resistanceLabel = appliedAmount < damage ? " (résistance)" : "";
    // Rage implacable (Barbare niveau 11, docs/adr/classes/barbarian.md point 4).
    const relentlessRageLabel = result?.relentlessRage ? " 🔥 Rage implacable — survit avec 1 PV !" : "";
    const defeated = participant.hp <= 0 ? " 💀 vaincu !" : "";
    lines.push(
      `🎲 ${player.name} — jet de sauvegarde ${abilityLabel} contre ${monsterParticipant.name} (DD ${dc})${rollModeLabel(save.rollMode)} : ${save.roll}+${modifier}${bonusLabel}=${save.total} → ${outcome} !${indomitableLabel}${luckLabel} ${appliedAmount} dégâts${evasionLabel}${resistanceLabel} (PV restants : ${participant.hp}/${participant.hpMax}).${concentrationCheckLabel(result)}${relentlessRageLabel}${defeated}`,
    );
  }

  if (lines.length === 0) return "";
  return `\n\n${lines.join("\n")}`;
}

// Résout un montant de soin depuis le format brut de data/spells.json
// (healAtSlotLevel) : soit un dé avec un suffixe "+ MOD" littéral à substituer
// par le modificateur d'aptitude réel du lanceur (ex. Cure Wounds : "1d8 + MOD"),
// soit une valeur fixe sans dé (ex. Aid : "5") — rollDice() n'accepte que le
// format "NdF[+/-N]", donc on ne l'appelle que si un dé est réellement présent.
function resolveHealAmount(raw, abilityMod) {
  const modToken = abilityMod >= 0 ? `+${abilityMod}` : `${abilityMod}`;
  const normalized = raw.replace(/\+\s*MOD\b/i, modToken).replace(/\s+/g, "");
  if (/^\d+$/.test(normalized)) return parseInt(normalized, 10);
  return dnd5eRules.rollDice(normalized);
}

/**
 * Résout mécaniquement un sort de soin lancé par un joueur en combat,
 * potentiellement sur plusieurs alliés (Mass Cure Wounds, Prayer of Healing)
 * désignés par le MJ via [CIBLES SOIN:...] (voir parseTags). Jet de soin réel
 * par cible (pas une moyenne fixe), appliqué via applyHeal (game-state.js,
 * phase 14 : plafond PV max, levée d'agonie/stabilisation, sync combat).
 * @param {object} player - gameState.players[id] du joueur dont c'est le tour
 * @param {string[]} targetIds - ids des alliés désignés par [CIBLES SOIN:...]
 * @param {{spell: object, slotLevel: number} | null} castSpell - sort sélectionné pour ce tour
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolvePlayerSpellHeal(player, targetIds, castSpell) {
  if (!castSpell || !castSpell.spell.healAtSlotLevel) return ""; // pas un sort de soin en contexte — rien à résoudre

  const { spell, slotLevel } = castSpell;
  const raw = spell.healAtSlotLevel[String(slotLevel)] || spell.healAtSlotLevel[String(spell.level)];
  if (!raw) return "";
  const abilityMod = spellcastingAbilityModifier(player);

  const lines = [];
  for (const targetId of targetIds) {
    const target = gameState.players[targetId];
    if (!target || !target.alive) continue; // cible invalide ou morte — pas de soin possible

    const amount = resolveHealAmount(raw, abilityMod);
    applyHeal(target, amount);
    traceCombat({
      type: "heal",
      spellId: spell.index,
      caster: player.name,
      target: target.name,
      amount,
      hpAfter: target.hp,
      hpMax: target.maxHp,
    });
    lines.push(`💚 ${spell.name} soigne ${target.name} : ${amount} PV (PV actuels : ${target.hp}/${target.maxHp}).`);
  }

  if (lines.length === 0) return "";
  return `\n\n${lines.join("\n")}`;
}

/**
 * Résout l'effet de Renvoi des morts-vivants du Conduit Divin (Clerc, complète
 * la phase 14) : chaque mort-vivant vivant du combat fait un jet de
 * sauvegarde de Sagesse contre 8 + bonus de maîtrise + modificateur de
 * Sagesse du Clerc ; en cas d'échec, effrayé (+ doit fuir, narratif) pour 10
 * rounds. Résolu en code, jamais par le MJ — symétrique de
 * resolvePlayerSpellSave. Ne fait rien (chaîne vide) hors combat ou si aucun
 * mort-vivant n'est présent.
 * @param {object} player - gameState.players[id] du Clerc qui invoque
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveTurnUndead(player) {
  if (!gameState.combat.active) return "";
  const monsters = dnd5eData.get("monsters");
  const undeadParticipants = gameState.combat.participants.filter(
    (p) => p.kind === "monster" && p.hp > 0 && monsters[p.monsterId]?.type === "undead",
  );
  if (undeadParticipants.length === 0) return "";

  const wisMod = dnd5eRules.abilityModifier(player.abilityScores?.wis ?? 10);
  const dc = 8 + dnd5eRules.proficiencyBonus(player.level) + wisMod;

  const lines = [];
  for (const target of undeadParticipants) {
    const monster = monsters[target.monsterId];
    const savingThrowProf = monster?.proficiencies?.find((p) => p.proficiency?.index === "saving-throw-wis");
    const modifier = savingThrowProf ? savingThrowProf.value : dnd5eRules.abilityModifier(monster?.wisdom ?? 10);
    const bonusDice = savingThrowBonusDiceFor(target.id);
    const disadvantage = hasDisadvantageOnSavingThrows(target.id);
    const advantage = hasAdvantageOnSavingThrows(target.id);
    const save = dnd5eRules.resolveSavingThrow({ modifier, dc, bonusDice, advantage, disadvantage });
    const bonusLabel = save.bonusRoll ? `+${save.bonusRoll}` : "";
    const outcome = save.success ? "réussi" : "raté";

    // Destruction des morts-vivants (Clerc niveaux 5/8/11/14/17, docs/adr/
    // classes/cleric.md point 2) — sur un échec, un mort-vivant de CR ≤ seuil
    // est détruit instantanément au lieu d'être seulement effrayé.
    let destroyLabel = "";
    if (!save.success) {
      const destroyUndeadCr = dnd5eSystem.resources.levelEntry("cleric", player.level).classSpecific.destroyUndeadCr;
      if ((monster?.challengeRating ?? Infinity) <= destroyUndeadCr) {
        applyCombatDamage(target.id, target.hp);
        destroyLabel = ` 💥 ${target.name} est détruit par le Renvoi des morts-vivants !`;
      } else {
        target.activeEffects = target.activeEffects || [];
        target.activeEffects.push({
          id: "frightened",
          label: "Effrayé",
          source: player.id,
          roundsRemaining: 10,
          mods: { disadvantageOnAttackRolls: true, mustFlee: true },
        });
      }
    }

    lines.push(
      `🎲 ${target.name} — jet de sauvegarde SAG contre le Renvoi des morts-vivants (DD ${dc})${rollModeLabel(save.rollMode)} : ${save.roll}+${modifier}${bonusLabel}=${save.total} → ${outcome} !${destroyLabel}${!save.success && !destroyLabel ? " Effrayé, cherche à fuir (10 rounds)." : ""}`,
    );
  }

  return `\n\n${lines.join("\n")}`;
}

/**
 * Résout l'Action rusée — Se cacher (Voleur, phase 21, fondation économie
 * d'action bonus) : jet de Discrétion (1d20 + modificateur de DEX + bonus de
 * maîtrise, le Voleur étant toujours maîtrisé en Discrétion RAW) contre la
 * Perception passive la plus élevée parmi les monstres vivants du combat
 * (simplification assumée, pas de jet de Perception actif par monstre).
 * Succès → effet `hidden` posé sur le participant du joueur, consommé au
 * prochain jet d'attaque (voir resolvePlayerAttack), pas décompté par round.
 * Échec → aucun effet, mais l'emplacement d'action bonus reste consommé
 * (décompté par l'appelant, server.js#POST /action).
 * @param {object} player - gameState.players[id] du joueur qui tente de se cacher
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveHideBonusAction(player) {
  const monsters = gameState.combat.participants.filter((p) => p.kind === "monster" && p.hp > 0);
  const monsterCatalog = dnd5eData.get("monsters");
  const dc =
    monsters.length > 0
      ? Math.max(...monsters.map((p) => monsterCatalog[p.monsterId]?.senses?.passivePerception ?? 10))
      : 10;

  const dexMod = dnd5eRules.abilityModifier(player.abilityScores?.dex ?? 10);
  const modifier = dexMod + dnd5eRules.proficiencyBonus(player.level);
  // resolveSavingThrow résout n'importe quel jet d20+modificateur vs DC
  // (nat 20/1 auto réussite/échec) — mécaniquement identique à un test de
  // compétence, réutilisée telle quelle plutôt que dupliquer la logique.
  const disadvantage = hasDisadvantageOnSavingThrows(player.id);
  const advantage = hasAdvantageOnSavingThrows(player.id);
  const check = dnd5eRules.resolveSavingThrow({ modifier, dc, advantage, disadvantage });

  if (!check.success) {
    return `\n\n🎲 ${player.name} tente de se cacher (Discrétion)${rollModeLabel(check.rollMode)} : ${check.roll}+${modifier}=${check.total} vs Perception passive ${dc} → raté, reste visible.`;
  }

  const participant = gameState.combat.participants.find((p) => p.id === player.id);
  if (participant) {
    participant.activeEffects = participant.activeEffects || [];
    participant.activeEffects.push({
      id: "hidden",
      label: "Caché",
      source: player.id,
      roundsRemaining: null, // consommé à l'usage (consumedOnNextAttack), pas par round
      // advantageOnNextAttack (phase 24) : mod dédié à l'avantage, distinct de
      // consumedOnNextAttack — Se cacher accorde RAW l'avantage, contrairement
      // à d'autres effets à consommation immédiate (Inspiration bardique).
      mods: { consumedOnNextAttack: true, advantageOnNextAttack: true },
    });
  }
  return `\n\n🎲 ${player.name} tente de se cacher (Discrétion)${rollModeLabel(check.rollMode)} : ${check.roll}+${modifier}=${check.total} vs Perception passive ${dc} → réussi ! Caché jusqu'à sa prochaine attaque.`;
}

/**
 * Résout l'activation de la Rage (Barbare, phase 24) : décompte fait par
 * l'appelant (server.js#POST /action), cette fonction pose seulement l'effet
 * actif "raging" (bonus de dégâts fixe, voir gm.js#resolvePlayerAttack — la
 * résistance aux dégâts encaissés est volontairement différée, voir l'ADR).
 * @param {object} player - gameState.players[id] du Barbare qui entre en rage
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveRageBonusAction(player) {
  const { rageDamageBonus } = dnd5eSystem.resources.levelEntry("barbarian", player.level).classSpecific;
  const participant = gameState.combat.participants.find((p) => p.id === player.id);
  // Rage persistante (Persistent Rage, Barbare niveau 15, docs/adr/classes/
  // barbarian.md point 4) — adaptation, pas une lecture RAW littérale : le
  // texte RAW ("ne se termine plus prématurément par manque d'activité") ne
  // correspond à rien ici, la rage n'expirant jamais par inactivité dans ce
  // moteur (seulement par un compteur fixe posé à l'activation). Accroche
  // retenue : dès le niveau 15, l'effet ne décompte plus jamais
  // (roundsRemaining: null, voir decrementActiveEffects) — la rage dure alors
  // jusqu'à la fin du combat ou l'inconscience, jamais par expiration de tour.
  const persistentRage = player.level >= 15;
  if (participant) {
    participant.activeEffects = participant.activeEffects || [];
    participant.activeEffects.push({
      id: "raging",
      label: "En rage",
      source: player.id,
      roundsRemaining: persistentRage ? null : 10, // 1 minute RAW, sauf Rage persistante
      mods: { damageBonus: rageDamageBonus },
    });
  }
  const durationLabel = persistentRage ? "durée illimitée — Rage persistante" : "10 rounds";
  return `\n\n🔥 ${player.name} entre en rage (+${rageDamageBonus} aux dégâts de mêlée, ${durationLabel}).`;
}

/**
 * Résout l'Inspiration bardique (Barde, phase 24) : décompte fait par
 * l'appelant, pose l'effet sur le participant CIBLE (pas le Barde) — un dé
 * bonus consommé sur son prochain jet d'attaque uniquement (écart RAW
 * assumé : pas de jet de compétence/sauvegarde, voir l'ADR).
 * @param {object} player - gameState.players[id] du Barde
 * @param {object} target - gameState.players[id] du bénéficiaire
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveBardicInspirationBonusAction(player, target) {
  const { bardicInspirationDie } = dnd5eSystem.resources.levelEntry("bard", player.level).classSpecific;
  const die = `1d${bardicInspirationDie}`;
  const participant = gameState.combat.participants.find((p) => p.id === target.id);
  if (participant) {
    participant.activeEffects = participant.activeEffects || [];
    participant.activeEffects.push({
      id: "bardic-inspiration",
      label: "Inspiration bardique",
      source: player.id,
      roundsRemaining: null, // consommé à l'usage (consumedOnNextAttack), pas par round
      mods: { attackRollBonusDice: die, consumedOnNextAttack: true },
    });
  }
  return `\n\n🎵 ${player.name} inspire ${target.name} (Inspiration bardique, ${die} sur son prochain jet d'attaque).`;
}

/**
 * Résout Second Wind (Guerrier, docs/adr/classes/fighter.md chantier 1) —
 * action bonus, 1d10 + niveau de Guerrier PV via applyHeal (game-state.js,
 * déjà utilisé pour Apposition des mains/soins de sort). La charge elle-même
 * est décomptée par l'appelant (server.js#POST /action, même registre que
 * Rage/Inspiration bardique), pas ici.
 * @param {object} player - gameState.players[id] du Guerrier
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveSecondWindBonusAction(player) {
  const amount = dnd5eRules.rollDice("1d10") + player.level;
  applyHeal(player, amount);
  return `\n\n💨 ${player.name} reprend son second souffle — ${amount} PV restaurés (PV actuels : ${player.hp}/${player.maxHp}).`;
}

/**
 * Résout l'attaque à l'arme secondaire (Two-Weapon Fighting, docs/adr/classes/
 * fighter.md chantier 5, prérequis transversal) — action bonus disponible à
 * TOUTE classe maniant deux armes légères (le prérequis d'équipement est déjà
 * vérifié par le registre, systems/dnd5e/bonus-actions.js). RAW simplifié :
 * un seul jet d'attaque/dégâts, sans les mécaniques qui s'accrochent
 * normalement à l'attaque PRINCIPALE du tour (pas de Rage/Attaque sournoise/
 * Combat en duel ici — ce sont des bonus de l'action d'attaque, pas de cette
 * action bonus séparée). Le modificateur de caractéristique n'est ajouté aux
 * dégâts QUE si `player.feats` contient "two-weapon-fighting" (RAW : sans ce
 * style, une attaque à l'arme légère en main secondaire n'ajoute jamais le
 * modificateur).
 * @param {object} player - gameState.players[id] du joueur qui attaque
 * @param {string} targetId - id du participant monstre ciblé
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveOffhandAttackBonusAction(player, targetId) {
  const target = gameState.combat.participants.find((p) => p.id === targetId && p.kind === "monster" && p.hp > 0);
  if (!target) return "\n\n⚠️ Cible invalide pour l'attaque à l'arme secondaire.";

  const weapon = getOffhandWeapon(player);
  if (!weapon) return "\n\n⚠️ Aucune arme secondaire équipée.";

  const dexMod = dnd5eRules.abilityModifier(player.abilityScores?.dex ?? 10);
  const strMod = dnd5eRules.abilityModifier(player.abilityScores?.str ?? 10);
  const isFinesse = weapon.properties?.some((p) => p.index === "finesse");
  const abilityMod = isFinesse ? Math.max(strMod, dexMod) : strMod;
  // Maîtrise d'arme — voir le même garde-fou dans resolvePlayerAttack ci-dessus.
  const classInfo = dnd5eData.get("classes")[player.classId];
  const isProficientWithWeapon = dnd5eRules.hasWeaponProficiency(dnd5eRules.classWeaponProficiencies(classInfo), weapon);
  const attackBonus = abilityMod + (isProficientWithWeapon ? dnd5eRules.proficiencyBonus(player.level) : 0);
  const targetAC = effectiveArmorClass(target);
  const bonusDice = attackRollBonusDiceFor(player.id);
  const disadvantage = hasDisadvantageOnAttackRolls(player.id) || hasDisadvantageAttackingTarget(target.id);
  const advantage = grantsAdvantageToAttackers(target.id) || hasPersistentAdvantageOnAttackRolls(player.id);
  const attack = dnd5eRules.resolveAttackRoll({ attackBonus, targetAC, bonusDice, advantage, disadvantage });
  const modeLabel = rollModeLabel(attack.rollMode);
  const bonusLabel = attack.bonusRoll ? `+${attack.bonusRoll}` : "";

  if (!attack.hit) {
    const fumbleLabel = attack.roll === 1 ? " (échec critique)" : "";
    return `\n\n🎲 ${player.name} attaque ${target.name} avec ${weapon.name} (main secondaire)${modeLabel} : ${attack.roll}+${attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → raté${fumbleLabel}.`;
  }

  const critLabel = attack.critical ? " 💥 Coup critique !" : "";
  const hasTwoWeaponFighting = (player.feats || []).includes("two-weapon-fighting");
  const rolled = dnd5eRules.rollDice(weapon.damage?.damageDice || "1d1", { critical: attack.critical });
  const damage = Math.max(1, rolled + (hasTwoWeaponFighting ? abilityMod : 0));
  const result = applyCombatDamage(target.id, damage);
  const styleLabel = hasTwoWeaponFighting ? " (dont modificateur de caractéristique — Combat à deux armes)" : "";
  const defeated = target.hp <= 0 ? " 💀 vaincu !" : "";
  return `\n\n🎲 ${player.name} attaque ${target.name} avec ${weapon.name} (main secondaire)${modeLabel} : ${attack.roll}+${attackBonus}${bonusLabel}=${attack.total} vs CA ${targetAC} → touché !${critLabel} ${damage} dégâts${styleLabel} (PV restants : ${target.hp}/${target.hpMax}).${concentrationCheckLabel(result)}${defeated}`;
}

/**
 * Résout la frappe bonus gratuite d'Arts martiaux (Moine, docs/adr/classes/
 * monk.md point 1, bénéfice 3) et Rafale de coups (1 Ki, chantier 2, `times:
 * 2`) — simplification assumée : cible choisie explicitement par le joueur
 * (comme l'attaque à l'arme secondaire ci-dessus), pas automatiquement "la
 * même cible que l'attaque principale" (RAW) — l'architecture requête/réponse
 * de ce jeu ne connaît la cible de l'action principale qu'après la réponse du
 * MJ IA, résolue APRÈS les actions bonus (voir reactions.js pour la même
 * contrainte documentée). Réutilise directement resolvePlayerAttack (même
 * logique Arts martiaux déjà câblée : DEX, dé de dégâts substitué) plutôt que
 * de dupliquer la résolution d'attaque.
 * @param {object} player - gameState.players[id] du Moine
 * @param {string} targetId - id du participant monstre ciblé
 * @param {number} [times=1] - nombre de frappes (1 = bénéfice Arts martiaux, 2 = Rafale de coups)
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveMartialArtsStrikeBonusAction(player, targetId, times = 1) {
  let narration = "";
  for (let i = 0; i < times; i++) {
    narration += resolvePlayerAttack(player, targetId);
  }
  return narration;
}

/**
 * Résout Défense patiente (Moine, docs/adr/classes/monk.md chantier 2) —
 * action Esquive en action bonus : pose le désavantage aux attaques contre
 * le Moine jusqu'à son prochain tour (roundsRemaining: 2, même convention que
 * Attaque téméraire/Contre-chant). Volet avantage aux jets de sauvegarde DEX
 * non câblé ici — resolveSavingThrow n'a aucune notion de "seulement les
 * sauvegardes DEX", contrairement à advantageOnSavingThrows (Contre-chant)
 * qui couvre toutes les sauvegardes sans distinction ; restreindre à une
 * seule caractéristique demanderait un mod dédié non justifié pour ce seul
 * cas d'usage — écart RAW assumé et documenté, comme Countercharm (F2).
 * @param {object} player - gameState.players[id] du Moine
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolvePatientDefenseBonusAction(player) {
  const participant = gameState.combat.participants.find((p) => p.id === player.id);
  if (participant) {
    participant.activeEffects = participant.activeEffects || [];
    participant.activeEffects.push({
      id: "patient-defense",
      label: "Défense patiente",
      source: player.id,
      roundsRemaining: 2,
      mods: { disadvantageForAttackersAgainst: true },
    });
  }
  return `\n\n🥋 ${player.name} prend une posture de défense patiente — désavantage aux attaques contre lui jusqu'à son prochain tour.`;
}

/**
 * Résout Pas du vent (Moine, docs/adr/classes/monk.md chantier 2) — décompte
 * de Ki fait par l'appelant (server.js#POST /action), aucun effet de jeu
 * applicable (aucun système de déplacement/position/attaque d'opportunité
 * dans ce moteur) — documenté comme tel, pas un oubli.
 * @param {object} player - gameState.players[id] du Moine
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveStepOfTheWindBonusAction(player) {
  return `\n\n💨 ${player.name} se déplace avec la vitesse du vent (Pas du vent).`;
}

/**
 * Résout un test de compétence désigné par le MJ via la balise
 * [JET DE COMPÉTENCE — Nom : skill-index DD N] (phase 5, moteur de jets de
 * compétence — voir docs/adr/creations-et-niveaux/05-phase-5-moteur-jets-competence.md).
 * Le MJ ne voit jamais le d20 brut : narre l'intention sans connaître le
 * résultat, pose la balise, puis ce résumé mécanique est concaténé à sa
 * narration en un seul appel (même principe que resolveHideBonusAction).
 * @param {object} player - gameState.players[id] du joueur désigné
 * @param {string} skillId - index SRD de la compétence (skills.json)
 * @param {number} dc - DD choisi par le MJ selon le contexte narratif
 * @returns {string} résumé mécanique déterministe à ajouter à la narration
 */
function resolveGenericSkillCheck(player, skillId, dc) {
  const skill = dnd5eData.get("skills")[skillId];
  if (!player || !skill) {
    return `\n\n🎲 (compétence "${skillId}" non reconnue, jet ignoré)`;
  }
  // Inspiration bardique (docs/adr/classes/bard.md chantier D2) — dé bonus
  // s'il en reste un non consommé sur ce joueur, retiré après usage.
  const inspirationDice = skillCheckBonusDiceFor(player.id);
  // Chance du Sombre Mécène (Occultiste Fiélon, docs/adr/classes/warlock.md
  // 2b) — même principe, dé bonus déclaré à l'avance.
  const luckDice = darkOnesOwnLuckBonusDiceFor(player);
  const bonusDice = [...inspirationDice, ...luckDice];
  let check = dnd5eRules.resolveSkillCheck(player, skillId, dc, bonusDice);
  if (inspirationDice.length > 0) consumeInspirationDice(player.id);
  if (luckDice.length > 0) consumeDarkOnesOwnLuck(player);
  const luckLabel = luckDice.length > 0 ? " (Chance du Sombre Mécène)" : "";
  const bonusLabel = check.bonusRoll ? `+${check.bonusRoll}` : "";

  // Coup de chance (Stroke of Luck, Voleur niveau 20, docs/adr/classes/
  // rogue.md) — même principe que ci-dessus (resolvePlayerAttack) : traite le
  // jet raté comme un 20 naturel plutôt que de simplement forcer la réussite,
  // pour rester cohérent avec le total affiché (modificateur/dés bonus
  // toujours additionnés, comme RAW "treat the d20 roll as a 20").
  let strokeOfLuckLabel = "";
  if (!check.success) {
    const strokeOfLuck = dnd5eReactions.reactionDefinition("stroke-of-luck");
    if ((player.reactionsEnabled || []).includes("stroke-of-luck") && strokeOfLuck.requires(player)) {
      player.resources.strokeOfLuck.current -= 1;
      const total = 20 + check.modifier + check.bonusRoll;
      check = { ...check, roll: 20, total, success: true, critical: true };
      strokeOfLuckLabel = " (Coup de chance)";
    }
  }

  const outcome = check.success ? "réussi" : "raté";
  return `\n\n🎲 ${player.name} — test de ${skill.name} (DD ${dc}) : ${check.roll}+${check.modifier}${bonusLabel}=${check.total} → ${outcome} !${strokeOfLuckLabel}${luckLabel}`;
}

// --- Parsing des balises ---------------------------------------------------

function parseTags(text, castSpell = null, metamagic = null) {
  // Auras du Paladin (docs/adr/classes/paladin.md) : Aura de courage/dévotion
  // bloque silencieusement l'application d'un effet plus bas dans cette
  // fonction (voir applyEffectMatches) — accumulé ici plutôt que narré
  // nulle part, puisque cette fonction ne renvoyait jusqu'ici jamais de
  // texte (appelée en instruction simple par tous ses appelants).
  let auraNarration = "";

  // [PV:player_id:25] — l'ID correspond à la clé dans gameState.players.
  // Léger : comportement inchangé caractère pour caractère (0 PV = mort).
  // dnd5e EN COMBAT STRUCTURÉ : 0 PV rend inconscient et déclenche le jet de
  // sauvegarde contre la mort (voir enterDyingState) plutôt que de tuer
  // directement — le tour du joueur (voir advanceTurn/promptDeathSaveIfNeeded
  // dans server.js) est ce qui déclenche chaque jet, donc ce mécanisme exige
  // un combat actif. Hors combat structuré (narration libre : piège, chute…),
  // rien n'appelle jamais ce joueur à rejouer un jet de sauvegarde — on garde
  // donc l'ancien comportement simple (0 PV = mort) pour ne pas le bloquer
  // indéfiniment hors de /action sans jamais lui proposer de jet. Toute
  // remontée au-dessus de 0 efface un état d'agonie/stabilisation hérité d'un
  // combat précédent, dans les deux cas.
  const pvMatches = text.matchAll(/\[PV:\s*([-\w]+):\s*(\d+)\]/g);
  for (const match of pvMatches) {
    const [, playerId, hp] = match;
    const player = gameState.players[playerId];
    if (!player) continue;
    const newHp = Math.max(0, parseInt(hp, 10));
    player.hp = newHp;
    if (gameState.systemId === "dnd5e") {
      if (newHp === 0) {
        if (gameState.combat.active) {
          if (player.alive && !player.dying && !player.stable) enterDyingState(player);
        } else if (player.alive) {
          player.alive = false;
        }
      } else {
        clearDeathSaveState(player);
      }
      syncCombatParticipantHp(playerId, newHp);
    } else if (newHp === 0) {
      player.alive = false;
    }
  }

  // Demande de jet : [JET D20 REQUIS — NomJoueur] — on cherche le joueur par son nom.
  const rollMatch = text.match(/\[JET\s+D20\s+REQUIS\s*[—\-]\s*([^\]]+)\]/i);
  if (rollMatch) {
    const nameLower = rollMatch[1].trim().toLowerCase();
    for (const [id, p] of Object.entries(gameState.players)) {
      if (p.name.toLowerCase() === nameLower) {
        gameState.pendingRollFor = { player: id };
        break;
      }
    }
  }

  // Butin accordé par le MJ : [OBJET:id_joueur:id_objet:quantite]
  // Le MJ utilise parfois le nom affiché du joueur (ex: "Grondin") au lieu de
  // son identifiant technique (ex: "grondin") malgré la consigne du prompt
  // système — on retombe donc sur une recherche par nom, comme pour le jet de dé.
  // Catalogue résolu selon le système actif (dnd5eSystem.getItems() couvre
  // aussi la monnaie, voir systems/dnd5e/currency.js) — jusqu'ici câblé en dur
  // sur le catalogue léger, ce qui rendait cette balise silencieusement
  // inopérante en partie dnd5e (ids d'objets différents des deux catalogues).
  const itemMatches = text.matchAll(/\[OBJET:\s*([-\w]+):\s*([-\w]+):\s*(\d+)\]/g);
  for (const match of itemMatches) {
    const [, rawPlayerId, itemId, qtyStr] = match;
    const player = resolvePlayer(rawPlayerId);
    const catalog = gameState.systemId === "dnd5e" ? dnd5eSystem.getItems() : ITEMS;
    const catalogItem = catalog[itemId];
    if (!player || !catalogItem) continue; // id inconnu — balise ignorée silencieusement
    const quantity = Math.max(1, parseInt(qtyStr, 10) || 1);
    grantItem(player, catalogItem, quantity);
  }

  // Scénarios enrichis (réseau de scènes/PNJ), voir
  // docs/plans/scenarios-enrichis-scenes-pnj.md — applicable aux deux
  // systèmes (léger + dnd5e), scenario.scenes/pnj additifs et optionnels :
  // toujours no-op tant que le scénario/la campagne active n'en déclare pas.
  // Tolérance accent (È/E, É/E) comme pour les autres balises, un modèle
  // local pouvant omettre les accents (voir ABILITY_ALIASES ci-dessous).
  const scenario = gameState.scenario || {};

  // [SCÈNE:id] — navigation ("on est maintenant ici") : id doit exister dans
  // scenario.scenes ET être accessible (son `requires` ⊆ resolvedScenes) ;
  // sinon ignorée + console.warn, même sévérité que les autres ids inconnus.
  // Pointeur libre vers un id, jamais une position dans le tableau — pour
  // supporter un graphe non linéaire et des lieux-hub.
  const sceneMatch = text.match(/\[SC[ÈE]NE:\s*([-\w]+)\]/i);
  if (sceneMatch && scenario.scenes) {
    const sceneId = sceneMatch[1];
    const scene = scenario.scenes.find((s) => s.id === sceneId);
    const accessible =
      scene && (scene.requires || []).every((req) => gameState.scenarioProgress.resolvedScenes.includes(req));
    if (accessible) {
      gameState.scenarioProgress.currentSceneId = sceneId;
    } else {
      console.warn(`[SCÈNE] id inconnu ou inaccessible dans la balise MJ : "${sceneId}" — balise ignorée`);
    }
  }

  // [SCÈNE RÉSOLUE:id] — résolution, distincte de [SCÈNE:id] : on peut
  // quitter un lieu sans l'avoir résolu (lieu-hub retraversé plusieurs fois).
  // Idempotent (pas de doublon si déjà résolue).
  const sceneResolvedMatches = text.matchAll(/\[SC[ÈE]NE\s+R[ÉE]SOLUE:\s*([-\w]+)\]/gi);
  for (const match of sceneResolvedMatches) {
    const sceneId = match[1];
    const scene = scenario.scenes?.find((s) => s.id === sceneId);
    if (!scene) {
      console.warn(`[SCÈNE RÉSOLUE] id inconnu dans la balise MJ : "${sceneId}" — balise ignorée`);
      continue;
    }
    if (!gameState.scenarioProgress.resolvedScenes.includes(sceneId)) {
      gameState.scenarioProgress.resolvedScenes.push(sceneId);
    }
  }

  // [PNJ:id:note] — évolution d'un PNJ : écrasement simple de son état
  // actuel (décision retenue pour cette itération, voir le plan), id doit
  // exister dans scenario.pnj.
  const pnjMatches = text.matchAll(/\[PNJ:\s*([-\w]+):\s*([^\]]+)\]/gi);
  for (const match of pnjMatches) {
    const [, pnjId, note] = match;
    if (!scenario.pnj?.[pnjId]) {
      console.warn(`[PNJ] id inconnu dans la balise MJ : "${pnjId}" — balise ignorée`);
      continue;
    }
    gameState.scenarioProgress.pnjState[pnjId] = { etatActuel: note.trim() };
  }

  // Combat (dnd5e uniquement) — voir docs/adr/systemes_jeu_multiples/04-phase-4-combat.md.
  if (gameState.systemId === "dnd5e") {
    // Ouverture d'une boutique marchand (phase 28, chantier marchand) :
    // [BOUTIQUE:id_marchand] — posé comme champ transitoire, consommé par
    // server.js juste après askGM() pour diffuser "shop_open" à tous les
    // joueurs (même registre que lastSkillCheckRoll/freeAction). id inconnu
    // (marchand absent de gameState.merchants) ignoré silencieusement, comme
    // pour [COMBAT DEBUT:...]/[OBJET:...] ci-dessus.
    const shopMatch = text.match(/\[BOUTIQUE:\s*([-\w]+)\]/i);
    if (shopMatch && gameState.merchants[shopMatch[1]]) {
      gameState.pendingShopOpen = shopMatch[1];
    }

    // Début : [COMBAT DEBUT:id_monstre:quantite,id_monstre2:quantite2]
    // Tolérance accent (E/É) comme pour SCÈNE/JET DE COMPÉTENCE : Claude
    // "corrige" spontanément DEBUT en DÉBUT malgré la consigne du prompt
    // système, ce qui faisait échouer silencieusement le déclenchement du
    // combat avant ce correctif.
    const combatStartMatch = text.match(/\[COMBAT\s+D[ÉE]BUT:([^\]]+)\]/i);
    if (combatStartMatch && !gameState.combat.active) {
      startCombat(combatStartMatch[1]);
    }

    // Garde-fou (repéré en playtest : un joueur charge dans la bataille, le
    // MJ narre un round complet — cible touchée, coup porté — via [CIBLE:...]
    // sans jamais poser [COMBAT DEBUT:...] au préalable. Comme toute balise
    // de ciblage/effet ci-dessous exige gameState.combat.active, le tag est
    // un no-op total et silencieux : aucun jet, aucun dégât, aucune trace,
    // alors que la narration affichée au joueur affirme le contraire. Même
    // filet que pour [JET DE COMPÉTENCE] plus haut : détection + log
    // seulement, pas de démarrage de combat déduit du contexte (trop risqué
    // à deviner côté serveur : quels monstres, quelle quantité).
    if (!gameState.combat.active) {
      const strayCombatTag = text.match(/\[(CIBLES?\s+SOIN|CIBLES?|ZONE|ETAT)\s*:[^\]]*\]/i);
      if (strayCombatTag) {
        console.warn(
          `[COMBAT] balise "${strayCombatTag[0]}" présente dans la réponse MJ alors qu'aucun combat n'est actif (probable [COMBAT DEBUT:...] manquant) — balise ignorée, aucune résolution mécanique effectuée`,
        );
      }
    }

    // Désignation de cible : [CIBLE:...] (une seule cible : arme ou sort à
    // jet d'attaque) ou [CIBLES:id1,id2,...] (plusieurs cibles : sort à jet
    // de sauvegarde en zone). Pendant un tour de monstre, [CIBLE:...] désigne
    // un joueur (resolvePlayer, comme avant). Pendant le tour d'un joueur qui
    // attaque, la résolution mécanique (jet d'attaque/sauvegarde + dégâts)
    // est faite juste après dans askGM(), voir resolvePlayerAttack() et
    // resolvePlayerSpellSave().
    const active = getActiveCombatParticipant();
    const targetsMatch = text.match(/\[CIBLES:([^\]]+)\]/i);
    if (targetsMatch && active?.kind === "player") {
      const ids = targetsMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((rawId) => resolveMonsterParticipant(rawId))
        .filter(Boolean)
        .map((p) => p.id);
      if (ids.length > 0) gameState.pendingPlayerSpellTargets = ids;
    } else {
      // \s* après les deux-points : le MJ IA écrit parfois "[CIBLE: id]" avec
      // une espace — sans tolérance ici, le regex ne matchait pas du tout et
      // l'attaque entière passait silencieusement à la trappe (repéré en
      // testant Rage/Frappe étourdissante en conditions réelles). Même
      // tolérance appliquée à PV/OBJET/ZONE/ETAT ci-dessous et dans stripTags.
      const targetMatch = text.match(/\[CIBLE:\s*([-\w]+)\]/i);
      if (targetMatch && gameState.combat.active) {
        if (active?.kind === "monster") {
          const target = resolvePlayer(targetMatch[1]);
          if (target) gameState.pendingTarget = target.id;
        } else if (active?.kind === "player") {
          const target = resolveMonsterParticipant(targetMatch[1]);
          if (target) gameState.pendingPlayerAttack = { targetId: target.id };
        }
      }
    }

    // Désignation de cible(s) de soin : [CIBLES SOIN:id1,id2,...] — symétrique
    // de [CIBLES:...] mais pour des alliés (sort de soin, phase 15). Résolu
    // via resolvePlayer (id technique ou nom affiché), comme [CIBLE:...] côté
    // monstre.
    const healTargetsMatch = text.match(/\[CIBLES\s+SOIN:([^\]]+)\]/i);
    if (healTargetsMatch && active?.kind === "player") {
      const healIds = healTargetsMatch[1]
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
        .map((rawId) => resolvePlayer(rawId))
        .filter(Boolean)
        .map((p) => p.id);
      if (healIds.length > 0) gameState.pendingPlayerHealTargets = healIds;
    }

    // Test de compétence mécanisé (phase 5, moteur de jets de compétence) :
    // [JET DE COMPÉTENCE — Nom : skill-index DD N] — remplace [JET D20
    // REQUIS] pour tout jet associé à une des 18 compétences SRD. Résolu par
    // le serveur en un seul appel (voir askGM ci-dessus), jamais par un
    // second aller-retour via /roll comme l'ancienne balise générique.
    const skillCheckMatch = text.match(
      /\[JET\s+DE\s+COMP[ÉE]TENCE\s*[—\-]\s*([^:]+):\s*([a-z-]+)\s+DD\s*(\d+)\]/i,
    );
    if (skillCheckMatch) {
      const [, rawName, skillId, dcStr] = skillCheckMatch;
      const nameLower = rawName.trim().toLowerCase();
      for (const [id, p] of Object.entries(gameState.players)) {
        if (p.name.toLowerCase() === nameLower) {
          gameState.pendingSkillCheck = { player: id, skillId: skillId.toLowerCase(), dc: parseInt(dcStr, 10) };
          break;
        }
      }
    } else {
      // Repéré en playtest (Sœur Mira examine un blessé) : le MJ invente
      // parfois un nom de compétence français ("SANTÉ") au lieu de
      // l'identifiant SRD attendu et/ou omet le ":"/le "DD N" — la balise ne
      // correspond alors plus à la grammaire stricte ci-dessus et passait
      // jusqu'ici totalement inaperçue (aucun pendingSkillCheck posé, aucun
      // jet proposé au joueur, silence total en logs). Même filet que pour
      // [SCÈNE]/[PNJ] plus haut : on détecte la tentative avec le motif large
      // (identique à celui de stripTags ci-dessous) et on logge pour rendre
      // toute récidive visible — pas de résolution de repli, pas de jet
      // déclenché à partir d'une balise mal formée.
      const looseSkillCheckMatch = text.match(/\[JET\s+DE\s+COMP[ÉE]TENCE[^\]]*\]/i);
      if (looseSkillCheckMatch) {
        console.warn(
          `[JET DE COMPÉTENCE] balise mal formée dans la réponse MJ (grammaire attendue "— Nom : identifiant-competence DD N") : "${looseSkillCheckMatch[0]}" — balise ignorée, aucun jet déclenché`,
        );
      }
    }

    // Effet de zone à jet de sauvegarde d'un monstre (phase 22, complète
    // l'Esquive totale du Voleur ; type de dégâts ajouté au point 1b,
    // docs/adr/classes/barbarian.md, pour la résistance de Rage) :
    // [ZONE:dd:caractéristique:dégâts:type_dégâts:id1,id2,...]
    // (ex. [ZONE:13:dex:4d6:fire:grondin,sylvain]) — symétrique de
    // [CIBLES:...] mais dans l'autre sens (monstre → joueurs). Résolu en fin
    // de resolveMonsterTurn, jamais par le MJ (voir resolveMonsterAreaSave).
    // Le champ type_dégâts est reconnu s'il est immédiatement suivi de ":" ;
    // repli sur l'ancien format à 4 champs (sans type) si absent — un modèle
    // moins strict que Claude (R2, docs/plans/integration-mj-local-ollama.md)
    // ou une réponse antérieure à ce chantier peut encore l'omettre, aucune
    // résistance de type n'est alors appliquée (comportement inchangé).
    let zoneMatch = text.match(
      /\[ZONE:\s*(\d+):\s*(\w+):\s*(\d+d\d+(?:[+-]\d+)?):\s*(\w+):\s*([^\]]+)\]/i,
    );
    let zoneDcStr, zoneRawAbility, zoneDamageDice, zoneRawDamageType, zoneIdsRaw;
    if (zoneMatch) {
      [, zoneDcStr, zoneRawAbility, zoneDamageDice, zoneRawDamageType, zoneIdsRaw] = zoneMatch;
    } else {
      zoneMatch = text.match(/\[ZONE:\s*(\d+):\s*(\w+):\s*(\d+d\d+(?:[+-]\d+)?):([^\]]+)\]/i);
      if (zoneMatch) [, zoneDcStr, zoneRawAbility, zoneDamageDice, zoneIdsRaw] = zoneMatch;
    }
    if (zoneMatch && active?.kind === "monster") {
      const ability = normalizeAbility(zoneRawAbility);
      if (!ability) {
        // R2 (docs/plans/integration-mj-local-ollama.md) : le regex ci-dessus
        // n'impose aucune contrainte sur ce champ (\w+ accepte n'importe quel
        // mot) — un modèle local moins strict que Claude peut renvoyer le mot
        // complet ou une variante plutôt que l'abréviation SRD attendue.
        // Ignorer la balise plutôt que de résoudre avec un modificateur
        // silencieusement faux (repli `?? 10` dans resolveMonsterAreaSave).
        console.warn(`[ZONE] caractéristique non reconnue dans la balise MJ : "${zoneRawAbility}" — balise ignorée`);
      } else {
        // Contrairement à `ability` ci-dessus, un type de dégâts non reconnu
        // (ou absent, ancien format) ne bloque jamais la résolution — juste
        // aucune résistance de type appliquée, RAW sans objet la plupart du
        // temps de toute façon (dégâts élémentaires hors B/P/S).
        const damageType = zoneRawDamageType ? normalizeDamageType(zoneRawDamageType) : null;
        if (zoneRawDamageType && !damageType) {
          console.warn(`[ZONE] type de dégâts non reconnu dans la balise MJ : "${zoneRawDamageType}" — résistance ignorée, effet de zone traité normalement`);
        }
        const zoneTargetIds = zoneIdsRaw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
          .map((rawId) => resolvePlayer(rawId))
          .filter(Boolean)
          .map((p) => p.id);
        if (zoneTargetIds.length > 0) {
          gameState.pendingMonsterAreaSave = {
            dc: parseInt(zoneDcStr, 10),
            ability,
            damageDice: zoneDamageDice,
            damageType,
            targetIds: zoneTargetIds,
          };
        }
      }
    }

    // États/conditions/buffs de combat (phase 16) : [ETAT:cible:id_effet:duree_rounds]
    // applique un effet (ex. [ETAT:gobelin-1:frightened:1], [ETAT:sylvain:bless:10]) ;
    // [ETAT FIN:cible:id_effet] le retire avant expiration naturelle. id_effet
    // résolu dans systems/dnd5e/condition-effects.js — un id d'effet ou de
    // cible inconnu est ignoré silencieusement, même tolérance que
    // [OBJET:...]/[PV:...]. Voir docs/adr/systemes_jeu_multiples/16-*.md.

    // Concentration (phase 17) : si le sort en cours de résolution est à
    // concentration, rompre toute concentration précédente du lanceur AVANT
    // de poser le nouvel effet (RAW : jamais deux sorts de concentration à la
    // fois), puis démarrer le suivi de la nouvelle concentration — une seule
    // fois pour tout ce tour, même si le sort touche plusieurs cibles (ex.
    // Bless sur 2 alliés = 2 effectRefs sous la même concentration).
    let concentrationCaster = null;
    if (castSpell?.spell.concentration && active?.kind === "player") {
      concentrationCaster = gameState.players[active.id];
      if (concentrationCaster) {
        if (concentrationCaster.concentration) breakConcentration(concentrationCaster);
        concentrationCaster.concentration = {
          spellId: castSpell.spell.index,
          spellName: castSpell.spell.name,
          effectRefs: [],
        };
      }
    }

    const applyEffectMatches = text.matchAll(/\[ETAT:([^:\]]+):\s*([-\w]+):\s*(\d+)\]/gi);
    for (const match of applyEffectMatches) {
      const [, rawTargetId, effectId, roundsStr] = match;
      const definition = dnd5eSystem.conditionEffects.effectDefinition(effectId.toLowerCase());
      const effectTarget = resolveCombatParticipant(rawTargetId.trim());
      if (!definition || !effectTarget) continue;
      // Aura de courage/dévotion (Paladin) : bloque frightened/charmed sur
      // n'importe quel joueur du groupe (Paladin inclus) — narré plutôt que
      // silencieusement ignoré, pour que le MJ/les joueurs comprennent
      // pourquoi l'effet annoncé par le MJ IA n'a pas pris.
      if (effectTarget.kind === "player") {
        const auraPaladin = auraBlockingCondition(effectId.toLowerCase());
        if (auraPaladin) {
          const auraLabel = effectId.toLowerCase() === "frightened" ? "Aura de courage" : "Aura de dévotion";
          const targetName = gameState.players[effectTarget.id]?.name || effectTarget.name;
          const paladinName = gameState.players[auraPaladin.id]?.name || auraPaladin.name;
          auraNarration += `\n\n🛡️ ${targetName} est protégé·e par l'${auraLabel} de ${paladinName} — ${definition.label} n'a aucun effet.`;
          continue;
        }
      }
      // Sort prolongé (Extended Spell, Ensorceleur, docs/adr/classes/
      // sorcerer.md chantier 2) — double la durée trackée en jeu (seuls les
      // sorts qui posent un activeEffect à roundsRemaining ont une durée
      // suivie dans ce moteur ; sans effet sur tout le reste, RAW-limité mais
      // documenté comme tel).
      const baseRounds = Math.max(1, parseInt(roundsStr, 10) || 1);
      const newEffect = {
        id: effectId.toLowerCase(),
        label: definition.label,
        source: active?.id ?? null,
        roundsRemaining: metamagic?.id === "extended-spell" ? baseRounds * 2 : baseRounds,
        mods: definition.mods,
      };
      effectTarget.activeEffects = effectTarget.activeEffects || [];
      effectTarget.activeEffects.push(newEffect);
      if (concentrationCaster) {
        concentrationCaster.concentration.effectRefs.push({ participantId: effectTarget.id, effectId: newEffect.id });
      }
    }

    const removeEffectMatches = text.matchAll(/\[ETAT\s+FIN:([^:\]]+):\s*([-\w]+)\]/gi);
    for (const match of removeEffectMatches) {
      const [, rawTargetId, effectId] = match;
      const effectTarget = resolveCombatParticipant(rawTargetId.trim());
      if (!effectTarget) continue;
      effectTarget.activeEffects = (effectTarget.activeEffects || []).filter(
        (e) => e.id !== effectId.toLowerCase(),
      );
    }

    // Action gratuite : [TOUR LIBRE] — question/observation du joueur qui ne
    // termine pas son tour (voir buildRulesPromptFragment). Consommé par
    // server.js juste après l'appel à askGM().
    if (/\[TOUR\s+LIBRE\]/i.test(text)) {
      gameState.freeAction = true;
    }

    // Fin : [COMBAT FIN]
    if (/\[COMBAT\s+FIN\]/i.test(text) && gameState.combat.active) {
      endCombat();
    }
  }

  // Fin de partie — fins multiples (réussite/échec), voir plan. [FIN] seul
  // reste rétrocompatible (id optionnel) : gameState.finished passe à true
  // dans tous les cas, endingId reste null si absent ou inconnu (repli sur
  // scenario.victoryMessage côté server.js, comportement historique).
  const finMatch = text.match(/\[FIN(?::\s*([-\w]+))?\]/);
  if (finMatch) {
    gameState.finished = true;
    const endingId = finMatch[1];
    if (endingId) {
      if (scenario.endings?.some((e) => e.id === endingId)) {
        gameState.endingId = endingId;
      } else {
        console.warn(`[FIN] id de fin inconnu dans la balise MJ : "${endingId}" — repli sur le message par défaut`);
      }
    }
  }

  return auraNarration;
}

// Table de correspondance tolérante pour le champ caractéristique de
// [ZONE:...] (renforcement R2, docs/plans/integration-mj-local-ollama.md) —
// un modèle local moins strict que Claude peut renvoyer le mot complet ou une
// variante plutôt que l'abréviation SRD attendue (voir aussi la clarification
// R1 dans systems/dnd5e/index.js#buildRulesPromptFragment). Renvoie null si
// aucune correspondance, pour que l'appelant ignore la balise plutôt que de
// deviner une caractéristique au hasard.
const ABILITY_ALIASES = {
  str: "str", strength: "str", force: "str",
  dex: "dex", dexterity: "dex", dexterite: "dex", dextérité: "dex",
  con: "con", constitution: "con",
  int: "int", intelligence: "int",
  wis: "wis", wisdom: "wis", sagesse: "wis",
  cha: "cha", charisma: "cha", charisme: "cha",
};

// Table de correspondance tolérante pour le champ type de dégâts de
// [ZONE:...] (docs/adr/classes/barbarian.md point 1b) — même principe que
// ABILITY_ALIASES : le MJ IA narre en français et peut glisser un mot
// français malgré la consigne du prompt système d'utiliser le terme SRD
// anglais. Renvoie null si aucune correspondance, pour que l'appelant
// traite l'effet de zone normalement sans résistance de type plutôt que de
// deviner un type au hasard (contrairement à `ability`, ce champ reste
// optionnel : son absence/non-reconnaissance ne bloque jamais la résolution
// du jet de sauvegarde lui-même).
const DAMAGE_TYPE_ALIASES = {
  acid: "acid", acide: "acid",
  bludgeoning: "bludgeoning", contondant: "bludgeoning", contondants: "bludgeoning",
  cold: "cold", froid: "cold",
  fire: "fire", feu: "fire",
  force: "force",
  lightning: "lightning", foudre: "lightning", eclair: "lightning", "éclair": "lightning",
  necrotic: "necrotic", necrotique: "necrotic", "nécrotique": "necrotic",
  piercing: "piercing", perforant: "piercing", perforants: "piercing",
  poison: "poison",
  psychic: "psychic", psychique: "psychic",
  radiant: "radiant",
  slashing: "slashing", tranchant: "slashing", tranchants: "slashing",
  thunder: "thunder", tonnerre: "thunder",
};

function normalizeDamageType(raw) {
  return DAMAGE_TYPE_ALIASES[String(raw || "").toLowerCase()] || null;
}

function normalizeAbility(raw) {
  return ABILITY_ALIASES[String(raw || "").toLowerCase()] || null;
}

// Résout un identifiant de joueur fourni par le MJ, qui peut être soit
// l'identifiant technique (ex: "grondin"), soit le nom affiché (ex: "Grondin").
function resolvePlayer(rawId) {
  if (gameState.players[rawId]) return gameState.players[rawId];
  const idLower = rawId.toLowerCase();
  return Object.values(gameState.players).find((p) => p.name.toLowerCase() === idLower) || null;
}

// Résout un monstre ciblé par [CIBLE:...] pendant le tour d'un joueur, parmi
// les participants de combat vivants — même tolérance id/nom que
// resolvePlayer() ci-dessus.
function resolveMonsterParticipant(rawId) {
  const candidates = gameState.combat.participants.filter((p) => p.kind === "monster" && p.hp > 0);
  const byId = candidates.find((p) => p.id === rawId);
  if (byId) return byId;
  const idLower = rawId.toLowerCase();
  return candidates.find((p) => p.name.toLowerCase() === idLower) || null;
}

// Résout un participant de combat (joueur OU monstre) par id technique ou nom
// affiché, sans filtrer sur son statut (contrairement à
// resolveMonsterParticipant qui exclut les monstres morts) — cible d'un effet
// [ETAT:...]/[ETAT FIN:...] (phase 16), qui peut viser l'un ou l'autre.
function resolveCombatParticipant(rawId) {
  const idLower = rawId.toLowerCase();
  return (
    gameState.combat.participants.find((p) => p.id === rawId) ||
    gameState.combat.participants.find((p) => p.name.toLowerCase() === idLower) ||
    null
  );
}

/**
 * Renvoie le texte sans les balises techniques (pour affichage client).
 */
function stripTags(text) {
  return text
    .replace(/\[PV:\s*[-\w]+:\s*\d+\]/g, "")
    .replace(/\[JET\s+D20\s+REQUIS[^\]]*\]/gi, "")
    // Phase 5 : jet de compétence mécanisé, même oubli à éviter que pour les
    // balises listées ci-dessous (CIBLES SOIN/ETAT) lors des phases précédentes.
    .replace(/\[JET\s+DE\s+COMP[ÉE]TENCE[^\]]*\]/gi, "")
    .replace(/\[OBJET:\s*[-\w]+:\s*[-\w]+:\s*\d+\]/g, "")
    .replace(/\[BOUTIQUE:\s*[-\w]+\]/gi, "")
    .replace(/\[COMBAT\s+D[ÉE]BUT:[^\]]+\]/gi, "")
    .replace(/\[COMBAT\s+FIN\]/gi, "")
    // Phase 15 : oublié à l'époque, corrigé en préparant la phase 22 (repéré
    // en testant [ZONE:...] en conditions réelles — la balise fuyait déjà en
    // narration joueur depuis la phase 15).
    .replace(/\[CIBLES\s+SOIN:[^\]]+\]/gi, "")
    .replace(/\[CIBLES:[^\]]+\]/gi, "")
    .replace(/\[CIBLE:\s*[-\w]+\]/gi, "")
    // Phase 16 : même oubli que ci-dessus, corrigé en même temps.
    .replace(/\[ETAT\s+FIN:[^\]]+\]/gi, "")
    .replace(/\[ETAT:[^\]]+\]/gi, "")
    // Phase 22.
    .replace(/\[ZONE:[^\]]+\]/gi, "")
    .replace(/\[TOUR\s+LIBRE\]/gi, "")
    // Scénarios enrichis (voir docs/plans/scenarios-enrichis-scenes-pnj.md) —
    // SCÈNE RÉSOLUE avant SCÈNE (même prudence que ETAT FIN/ETAT), bien que
    // les deux regex ne puissent pas se chevaucher ici (colonne immédiate
    // après "NE" pour la navigation, jamais le cas pour la résolution).
    .replace(/\[SC[ÈE]NE\s+R[ÉE]SOLUE:[^\]]+\]/gi, "")
    .replace(/\[SC[ÈE]NE:\s*[-\w]+\]/gi, "")
    .replace(/\[PNJ:[^\]]+\]/gi, "")
    .replace(/\[FIN(?::[^\]]+)?\]/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// --- Helpers ---------------------------------------------------------------

// Journalise l'usage renvoyé par le fournisseur MJ actif (voir mj-providers/,
// forme commune de `usage` — remplace l'ancien logCacheUsage() propre à
// Anthropic). Format différent par fournisseur : lecture/écriture de cache
// pour Claude, tokens/durée pour Ollama (pas de notion de cache).
function logProviderUsage(providerId, usage = {}) {
  if (providerId === "anthropic") {
    console.log(
      `[CACHE] lecture=${usage.cacheReadTokens || 0} ecriture=${usage.cacheWriteTokens || 0} plein_tarif=${usage.fullPriceTokens || 0}`,
    );
  } else {
    console.log(
      `[OLLAMA] tokens_prompt=${usage.promptTokens ?? "?"} tokens_reponse=${usage.responseTokens ?? "?"} duree_ms=${usage.durationMs ?? "?"}`,
    );
  }
}

module.exports = {
  askGM,
  openingNarration,
  parseTags,
  stripTags,
  buildSystemPrompt,
  resolveMonsterTurn,
  resolveTurnUndead,
  resolveHideBonusAction,
  resolveRageBonusAction,
  resolveBardicInspirationBonusAction,
  resolveSecondWindBonusAction,
  resolveOffhandAttackBonusAction,
  resolveMartialArtsStrikeBonusAction,
  resolvePatientDefenseBonusAction,
  resolveStepOfTheWindBonusAction,
};
